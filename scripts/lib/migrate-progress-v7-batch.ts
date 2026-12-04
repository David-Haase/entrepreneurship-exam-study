import { Buffer } from "node:buffer";
import { hash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { Bank } from "../../src/client/core/types.ts";
import { progressObjectKey } from "../../src/server/progress/s3-store.ts";
import { isObject } from "../../src/shared/decode.ts";
import { isProgressBankId } from "../../src/shared/progress.ts";
import {
  emptyStats,
  legacySignatureAliases,
  migrateProgressJson,
  type JsonMigrationResult,
  type MigrationStats
} from "./migrate-progress-v7.ts";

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
  totals.unmatchedCourseRecordsKept += next.unmatchedCourseRecordsKept;
  totals.resetCourseRecords += next.resetCourseRecords;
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

interface MigrationObject {
  readonly key: string;
  readonly otherBank: boolean;
}

function readObjectBank(key: string): string | null {
  const [, profile, encodedBank] = /^profiles\/([0-9a-f]{64})\/([A-Za-z0-9_-]+)\.json$/.exec(key) ?? [];
  if (!profile || !encodedBank) return null;
  const bank = Buffer.from(encodedBank, "base64url").toString("utf8");
  return isProgressBankId(bank) && progressObjectKey(profile, bank) === key ? bank : null;
}

function decodeObjects(
  keys: readonly string[],
  courseBank: string,
  report: BatchReport,
  prefix = ""
): MigrationObject[] {
  const objects: MigrationObject[] = [];
  report.scanned = keys.length;
  for (const key of keys) {
    const bank = readObjectBank(`${prefix}${key}`);
    if (bank === null) {
      report.corrupt.push({
        key,
        error: "Invalid object path. Expected profiles/<64-hex profile>/<base64url bank ID>.json"
      });
      continue;
    }
    const otherBank = bank !== courseBank;
    if (otherBank) report.otherBankObjects += 1;
    objects.push({ key, otherBank });
  }
  return objects;
}

function recordMigrationOutcome(report: BatchReport, key: string, result: JsonMigrationResult): void {
  if (result.status === "corrupt") {
    report.corrupt.push({ key, error: result.error });
    return;
  }
  addStats(report.totals, result.stats);
  if (result.status === "unchanged") report.unchanged += 1;
  else report.migrated += 1;
}

function canApply(report: BatchReport): boolean {
  if (report.mode !== "apply") return false;
  if (report.corrupt.length === 0) return true;
  report.migrated = 0;
  return false;
}

function listJsonFiles(directory: string, prefix = ""): string[] {
  const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  return entries.flatMap(entry => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink())
      throw new Error(`Snapshot contains a symbolic link at ${relative}. Copy the actual files.`);
    if (entry.isDirectory()) return listJsonFiles(path.join(directory, entry.name), relative);
    if (!entry.name.endsWith(".json")) return [];
    if (!entry.isFile()) throw new Error(`Snapshot object ${relative} must be a regular file.`);
    return [relative];
  });
}

interface DirectoryWrite {
  readonly key: string;
  readonly sourceHash: string;
  readonly json?: string;
}

function planDirectoryObject(
  options: DirectoryOptions,
  object: MigrationObject,
  report: BatchReport
): DirectoryWrite | null {
  const { sourceDir, outDir, apply, bank, legacyAliases = legacySignatureAliases } = options;
  const { key, otherBank } = object;
  const source = readFileSync(path.join(sourceDir, key));
  const result = migrateProgressJson(source.toString("utf8"), otherBank ? null : bank, legacyAliases);
  recordMigrationOutcome(report, key, result);
  if (!apply || result.status === "corrupt" || (result.status === "unchanged" && outDir === undefined)) return null;
  return { key, sourceHash: hash("sha256", source), ...(result.status === "migrated" && { json: result.json }) };
}

function writeSnapshotFile(target: string, content: string | Buffer): void {
  const directory = path.dirname(target);
  mkdirSync(directory, { recursive: true });
  const staging = mkdtempSync(path.join(directory, ".progress-v7-"));
  try {
    const staged = path.join(staging, "object");
    writeFileSync(staged, content, { mode: 0o600 });
    renameSync(staged, target);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function writeDirectoryObject(options: DirectoryOptions, write: DirectoryWrite, report: BatchReport): void {
  const { sourceDir, outDir } = options;
  const { key, sourceHash, json } = write;
  const source = readFileSync(path.join(sourceDir, key));
  if (hash("sha256", source) !== sourceHash) {
    report.conflicts.push(key);
    if (json !== undefined) report.migrated -= 1;
    return;
  }
  const target = path.join(outDir ?? sourceDir, key);
  writeSnapshotFile(target, json ?? source);
}

export function migrateDirectory(options: DirectoryOptions): BatchReport {
  const report = createReport(options.apply);
  const keys = listJsonFiles(options.sourceDir);
  const prefix = keys.some(key => key.startsWith("profiles/")) ? "" : "profiles/";
  const objects = decodeObjects(keys, options.bank.id, report, prefix);
  if (report.corrupt.length > 0) return report;
  const writes: DirectoryWrite[] = [];
  for (const object of objects) {
    const write = planDirectoryObject(options, object, report);
    if (write !== null) writes.push(write);
  }
  if (canApply(report)) for (const write of writes) writeDirectoryObject(options, write, report);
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

interface BucketWrite {
  readonly key: string;
  readonly json: string;
  readonly etag: string;
}

async function putIfMatched(options: BucketOptions, { key, json, etag }: BucketWrite): Promise<"written" | "conflict"> {
  try {
    await options.client.send(
      new PutObjectCommand({
        Bucket: options.bucket,
        Key: key,
        ContentType: "application/json",
        Body: json,
        IfMatch: etag
      })
    );
    return "written";
  } catch (error) {
    if (isFailedCondition(error)) return "conflict";
    throw error;
  }
}

async function planBucketObject(
  options: BucketOptions,
  object: MigrationObject,
  report: BatchReport
): Promise<BucketWrite | null> {
  const { client, bucket, apply, bank, legacyAliases = legacySignatureAliases } = options;
  const { key, otherBank } = object;
  const fetched = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!fetched.Body || !fetched.ETag) {
    report.corrupt.push({ key, error: "Missing S3 body or ETag" });
    return null;
  }
  const result = migrateProgressJson(await fetched.Body.transformToString(), otherBank ? null : bank, legacyAliases);
  recordMigrationOutcome(report, key, result);
  return apply && result.status === "migrated" ? { key, json: result.json, etag: fetched.ETag } : null;
}

export async function migrateS3Bucket(options: BucketOptions): Promise<BatchReport> {
  const report = createReport(options.apply);
  const keys = await listBucketKeys(options.client, options.bucket, options.prefix ?? "profiles/");
  const objects = decodeObjects(keys, options.bank.id, report);
  if (report.corrupt.length > 0) return report;
  const writes: BucketWrite[] = [];
  for (const object of objects) {
    const write = await planBucketObject(options, object, report);
    if (write !== null) writes.push(write);
  }
  if (!canApply(report)) return report;
  for (const write of writes) {
    if ((await putIfMatched(options, write)) === "conflict") {
      report.migrated -= 1;
      report.conflicts.push(write.key);
    }
  }
  return report;
}

export function formatReport(report: BatchReport): string {
  const { totals } = report;
  const lines = [
    `Mode: ${report.mode}`,
    `Scanned: ${String(report.scanned)} (migrated: ${String(report.migrated)}, unchanged: ${String(report.unchanged)}, conflicts: ${String(report.conflicts.length)}, corrupt: ${String(report.corrupt.length)}, other-bank: ${String(report.otherBankObjects)})`,
    `Records kept: ${String(totals.keptRecords)} (unmatched in course slot: ${String(totals.unmatchedCourseRecordsKept)}), remapped aliases: ${String(totals.remappedAliases)}, exact course signature resets: ${String(totals.resetCourseRecords)}, dropped invalid: ${String(totals.droppedInvalidEntries)}`,
    `Pseudo-records removed: ${String(totals.removedPseudoRecords)} (reviewSettings extracted: ${String(totals.extractedReviewSettings)}, sampling extracted: ${String(totals.extractedSampling)})`,
    `Backfills: practiceCount=${String(totals.backfilledPracticeCount)}, everIncorrect=${String(totals.backfilledEverIncorrect)}, syncReviewedAt=${String(totals.backfilledSyncReviewedAt)}, syncParkedAt=${String(totals.backfilledSyncParkedAt)}, stripped legacy fields=${String(totals.strippedLegacyFields)}`
  ];
  if (report.mode === "apply" && report.corrupt.length > 0) lines.push("Preflight blocked all writes.");
  for (const key of report.conflicts) lines.push(`Conflict (skipped): ${key}`);
  for (const item of report.corrupt) lines.push(`Corrupt (${item.error}): ${item.key}`);
  return lines.join("\n");
}
