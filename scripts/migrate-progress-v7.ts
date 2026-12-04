import { Buffer } from "node:buffer";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Bank } from "../src/client/core/types.ts";
import { isObject } from "../src/shared/decode.ts";
import { loadCourse } from "./lib/course.ts";
import {
  emptyStats,
  legacySignatureAliases,
  migrateProgressJson,
  type JsonMigrationResult,
  type MigrationStats
} from "./lib/migrate-progress-v7.ts";

const usage = `usage:
  node scripts/migrate-progress-v7.ts --source-dir <dir> [--out-dir <dir>] [--apply]
  node scripts/migrate-progress-v7.ts --bucket <name> [--region <region>] [--apply]

Migrates progress documents to protocol v7 (dry-run by default; pass --apply to write).`;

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

async function runCli(): Promise<void> {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      apply: { type: "boolean", default: false },
      "source-dir": { type: "string" },
      "out-dir": { type: "string" },
      bucket: { type: "string" },
      region: { type: "string", default: "eu-north-1" }
    }
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const sourceDir = values["source-dir"];
  const bucket = values.bucket;
  if ((sourceDir === undefined) === (bucket === undefined)) {
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  const { bank } = loadCourse();
  const report =
    sourceDir !== undefined
      ? migrateDirectory({
          sourceDir,
          ...(values["out-dir"] !== undefined && { outDir: values["out-dir"] }),
          apply: values.apply,
          bank
        })
      : await migrateS3Bucket({
          client: new S3Client({ region: values.region }),
          bucket: bucket ?? "",
          apply: values.apply,
          bank
        });
  console.log(formatReport(report));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
