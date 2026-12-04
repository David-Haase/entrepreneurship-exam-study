import { Buffer } from "node:buffer";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Bank } from "../src/client/core/types.ts";
import { isObject, parseJson } from "../src/shared/decode.ts";
import { loadCourse } from "./lib/course.ts";
import {
  emptyStats,
  legacySignatureAliases,
  migrateCustomBankDocument,
  migrateProgressDocument,
  migrateProgressJson,
  type JsonMigrationResult,
  type MigrationStats
} from "./lib/migrate-progress-v7.ts";

const usage = `usage:
  node scripts/migrate-progress-v7.ts --source-dir <dir> [--out-dir <dir>] [--apply]
  node scripts/migrate-progress-v7.ts --bucket <name> [--region <region>] [--apply]
  node scripts/migrate-progress-v7.ts --backup <file> --out-file <new file>

Batch migration is dry-run by default. Pass --apply to write. A corrupt document or write conflict makes the batch exit with status 1.

Backup conversion runs offline and writes a new file ready to import. The output must not exist.`;

export interface BatchReport {
  readonly mode: "dry-run" | "apply";
  scanned: number;
  migrated: number;
  unchanged: number;
  otherBankObjects: number;
  conflicts: string[];
  corrupt: { readonly key: string; readonly error: string }[];
  readonly totals: MigrationStats;
}

export interface DirectoryOptions {
  readonly sourceDir: string;
  readonly outDir?: string;
  readonly apply: boolean;
  readonly bank: Bank;
  readonly legacyAliases?: Readonly<Record<string, string>>;
}

export interface BucketOptions {
  readonly client: S3Client;
  readonly bucket: string;
  readonly prefix?: string;
  readonly apply: boolean;
  readonly bank: Bank;
  readonly legacyAliases?: Readonly<Record<string, string>>;
}

function createReport(apply: boolean): BatchReport {
  return {
    mode: apply ? "apply" : "dry-run",
    scanned: 0,
    migrated: 0,
    unchanged: 0,
    otherBankObjects: 0,
    conflicts: [],
    corrupt: [],
    totals: emptyStats()
  };
}

function addStats(totals: MigrationStats, next: MigrationStats): void {
  totals.keptRecords += next.keptRecords;
  totals.remappedAliases += next.remappedAliases;
  totals.droppedUnknownOrRetired += next.droppedUnknownOrRetired;
  totals.droppedSignatureMismatch += next.droppedSignatureMismatch;
  totals.droppedInvalidEntries += next.droppedInvalidEntries;
  totals.removedPseudoRecords += next.removedPseudoRecords;
  totals.extractedReviewSettings = totals.extractedReviewSettings || next.extractedReviewSettings;
  totals.extractedSampling = totals.extractedSampling || next.extractedSampling;
  totals.backfilledPracticeCount += next.backfilledPracticeCount;
  totals.backfilledEverIncorrect += next.backfilledEverIncorrect;
  totals.backfilledSyncReviewedAt += next.backfilledSyncReviewedAt;
  totals.backfilledSyncParkedAt += next.backfilledSyncParkedAt;
  totals.strippedLegacyFields += next.strippedLegacyFields;
}

function isOtherBankObject(key: string, defaultBankId: string): boolean {
  const match = /(?:^|\/)profiles\/[0-9a-f]{64}\/([^/]+)\.json$/.exec(key.replaceAll("\\", "/"));
  if (!match?.[1]) return false;
  return Buffer.from(match[1], "base64url").toString("utf8") !== defaultBankId;
}

function recordMigrationOutcome(report: BatchReport, key: string, result: JsonMigrationResult): boolean {
  if (result.status === "corrupt") {
    report.corrupt.push({ key, error: result.error });
    return false;
  }
  addStats(report.totals, result.stats);
  if (result.status === "unchanged") {
    report.unchanged += 1;
    return false;
  }
  report.migrated += 1;
  return true;
}

function listJsonFiles(directory: string, prefix = ""): string[] {
  const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  return entries.flatMap(entry => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return listJsonFiles(path.join(directory, entry.name), relative);
    return entry.name.endsWith(".json") ? [relative] : [];
  });
}

export function migrateDirectory(options: DirectoryOptions): BatchReport {
  const { sourceDir, outDir, apply, bank, legacyAliases = legacySignatureAliases } = options;
  const report = createReport(apply);
  for (const relative of listJsonFiles(sourceDir)) {
    report.scanned += 1;
    const otherBank = isOtherBankObject(relative, bank.id);
    if (otherBank) report.otherBankObjects += 1;
    const text = readFileSync(path.join(sourceDir, relative), "utf8");
    const result = migrateProgressJson(text, otherBank ? null : bank, legacyAliases);
    const changed = recordMigrationOutcome(report, relative, result);
    if (!apply || result.status === "corrupt") continue;
    if (!changed && outDir === undefined) continue;
    const target = path.join(outDir ?? sourceDir, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, result.json);
  }
  return report;
}

function isFailedCondition(error: unknown): boolean {
  const status = isObject(error) && isObject(error["$metadata"]) ? error["$metadata"]["httpStatusCode"] : undefined;
  return status === 409 || status === 412;
}

async function listBucketKeys(client: S3Client, bucket: string, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ...(token !== undefined && { ContinuationToken: token })
      })
    );
    for (const item of page.Contents ?? []) {
      if (item.Key?.endsWith(".json")) keys.push(item.Key);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token !== undefined);
  return keys;
}

async function putIfMatched(
  options: BucketOptions,
  key: string,
  body: string,
  etag: string
): Promise<"written" | "conflict"> {
  try {
    await options.client.send(
      new PutObjectCommand({
        Bucket: options.bucket,
        Key: key,
        ContentType: "application/json",
        Body: body,
        IfMatch: etag
      })
    );
    return "written";
  } catch (error) {
    if (isFailedCondition(error)) return "conflict";
    throw error;
  }
}

async function migrateBucketObject(options: BucketOptions, key: string, report: BatchReport): Promise<void> {
  const { client, bucket, apply, bank, legacyAliases = legacySignatureAliases } = options;
  report.scanned += 1;
  const otherBank = isOtherBankObject(key, bank.id);
  if (otherBank) report.otherBankObjects += 1;
  const fetched = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!fetched.Body || !fetched.ETag) {
    report.corrupt.push({ key, error: "Missing S3 body or ETag" });
    return;
  }
  const result = migrateProgressJson(await fetched.Body.transformToString(), otherBank ? null : bank, legacyAliases);
  const changed = recordMigrationOutcome(report, key, result);
  if (!changed || !apply || result.status !== "migrated") return;
  if ((await putIfMatched(options, key, result.json, fetched.ETag)) === "conflict") {
    report.migrated -= 1;
    report.conflicts.push(key);
  }
}

export async function migrateS3Bucket(options: BucketOptions): Promise<BatchReport> {
  const report = createReport(options.apply);
  const keys = await listBucketKeys(options.client, options.bucket, options.prefix ?? "profiles/");
  for (const key of keys) {
    await migrateBucketObject(options, key, report);
  }
  return report;
}

export function formatReport(report: BatchReport): string {
  const { totals } = report;
  const lines = [
    `Mode: ${report.mode}`,
    `Scanned: ${String(report.scanned)} (migrated: ${String(report.migrated)}, unchanged: ${String(report.unchanged)}, conflicts: ${String(report.conflicts.length)}, corrupt: ${String(report.corrupt.length)}, other-bank: ${String(report.otherBankObjects)})`,
    `Records kept: ${String(totals.keptRecords)}, remapped aliases: ${String(totals.remappedAliases)}, dropped unknown/retired: ${String(totals.droppedUnknownOrRetired)}, dropped signature mismatch: ${String(totals.droppedSignatureMismatch)}, dropped invalid: ${String(totals.droppedInvalidEntries)}`,
    `Pseudo-records removed: ${String(totals.removedPseudoRecords)} (reviewSettings extracted: ${String(totals.extractedReviewSettings)}, sampling extracted: ${String(totals.extractedSampling)})`,
    `Backfills: practiceCount=${String(totals.backfilledPracticeCount)}, everIncorrect=${String(totals.backfilledEverIncorrect)}, syncReviewedAt=${String(totals.backfilledSyncReviewedAt)}, syncParkedAt=${String(totals.backfilledSyncParkedAt)}, stripped legacy fields=${String(totals.strippedLegacyFields)}`
  ];
  for (const key of report.conflicts) lines.push(`Conflict (skipped): ${key}`);
  for (const item of report.corrupt) lines.push(`Corrupt (${item.error}): ${item.key}`);
  return lines.join("\n");
}

function readProgressBackup(source: string) {
  const parsed = parseJson(readFileSync(source, "utf8"));
  if (!parsed.ok || !isObject(parsed.value)) throw new Error("Invalid progress backup JSON.");
  const { bank, schemaVersion, records, reviewSettings, sampling } = parsed.value;
  if (typeof bank !== "string" || bank.trim() === "" || schemaVersion !== 1 || !isObject(records)) {
    throw new Error("Invalid progress backup. Expected a schemaVersion 1 file with a bank ID and records.");
  }
  return { bank, schemaVersion, document: { revision: 1, records, reviewSettings, sampling } };
}

function writeMigratedBackup(source: string, destination: string, courseBank: Bank): void {
  const { bank, schemaVersion, document } = readProgressBackup(source);
  const migrated =
    bank === courseBank.id ? migrateProgressDocument(document, courseBank) : migrateCustomBankDocument(document);
  const { records, reviewSettings, sampling } = migrated.document;
  const output = JSON.stringify({ schemaVersion, bank, records, reviewSettings, sampling });
  writeFileSync(destination, output, { flag: "wx", mode: 0o600 });
  console.log(`Converted progress backup to ${destination}.`);
}

function parseCliOptions() {
  return parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      apply: { type: "boolean", default: false },
      "source-dir": { type: "string" },
      "out-dir": { type: "string" },
      bucket: { type: "string" },
      region: { type: "string" },
      backup: { type: "string" },
      "out-file": { type: "string" }
    }
  }).values;
}

type CliOptions = ReturnType<typeof parseCliOptions>;

function validCliOptions(values: CliOptions): boolean {
  const { backup, bucket, region, apply, "source-dir": sourceDir, "out-dir": outDir, "out-file": outFile } = values;
  const sourceCount = [backup, sourceDir, bucket].filter(source => source !== undefined).length;
  return (
    sourceCount === 1 &&
    (backup === undefined) === (outFile === undefined) &&
    (outDir === undefined || sourceDir !== undefined) &&
    (region === undefined || bucket !== undefined) &&
    (backup === undefined || !apply)
  );
}

async function runBatch(values: CliOptions, bank: Bank): Promise<void> {
  const { bucket, region, apply, "source-dir": sourceDir, "out-dir": outDir } = values;
  const report =
    sourceDir !== undefined
      ? migrateDirectory({ sourceDir, ...(outDir !== undefined && { outDir }), apply, bank })
      : await migrateS3Bucket({
          client: new S3Client({ region: region ?? "eu-north-1" }),
          bucket: bucket ?? "",
          apply,
          bank
        });
  console.log(formatReport(report));
  if (report.corrupt.length > 0 || report.conflicts.length > 0) process.exitCode = 1;
}

async function runCli(): Promise<void> {
  const values = parseCliOptions();
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!validCliOptions(values)) {
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  const { bank } = loadCourse();
  const { backup, "out-file": outFile } = values;
  if (backup !== undefined && outFile !== undefined) writeMigratedBackup(backup, outFile, bank);
  else await runBatch(values, bank);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
