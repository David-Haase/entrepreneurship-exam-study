import { questionSignatures } from "../../src/client/core/fingerprint.ts";
import { latestReviewSettings, normalizeProgressRecord } from "../../src/client/core/records.ts";
import type { Bank, ProgressRecord } from "../../src/client/core/types.ts";
import { parseSavedProgress } from "../../src/server/progress/api.ts";
import {
  emptyDict,
  isCalendarDate,
  isCount,
  isObject,
  isString,
  parseJson,
  type Dict
} from "../../src/shared/decode.ts";
import {
  decodeSamplingPreferences,
  decodeSavedReviewSettings,
  defaultSamplingPreferences,
  mergeSamplingPreferences,
  updatedProgressSettings,
  type ProgressDocument,
  type ProgressEntry,
  type ReviewSettings,
  type SamplingPreferences
} from "../../src/shared/progress.ts";

/** Maps the seven historical S3 signatures to their current unaliased signatures in the bank. */
export const legacySignatureAliases: Readonly<Record<string, string>> = Object.freeze({
  "G11-49-7839eddc": "G11-49-1d05247c",
  "G7-43-df645d1b": "G7-43-380b916e",
  "G13-46-834721d6": "G13-46-1633a6f6",
  "G6-NEW-01-a181a160": "G6-NEW-01-c55c773e",
  "G11-36-1e4247bc": "G11-36-ad3e5efc",
  "G10-22-1326eaa2": "G10-22-c2ddacb8",
  "G7-NEW-10-9b28e086": "G7-NEW-10-afee9b23"
});

/** Official v6 signatures for the three exam questions revised in this release. */
const legacyResetSignatures: Readonly<Record<string, string>> = Object.freeze({
  "S25-1": "S25-1-4e04dd19",
  "S25-16": "S25-16-1ad2fada",
  "S25-19": "S25-19-a0e2e505"
});

const pseudoRecordPrefix = "@study/";
const reviewSettingsSignature = "study-review-settings/v1";
const scenarioSignature = "study-scenario-samples/v1";
const canonicalRecordKeys = new Set([
  "firstSeen",
  "lastReviewed",
  "due",
  "recallStreak",
  "recallAttempts",
  "recallCorrect",
  "practiceCount",
  "syncReviewedAt",
  "syncParkedAt",
  "reviewRequestedAt",
  "lastResult",
  "parked",
  "everIncorrect",
  "firstRecallByDay",
  "activityByDay"
]);

export interface MigrationStats {
  keptRecords: number;
  remappedAliases: number;
  unmatchedCourseRecordsKept: number;
  resetCourseRecords: number;
  droppedInvalidEntries: number;
  removedPseudoRecords: number;
  extractedReviewSettings: boolean;
  extractedSampling: boolean;
  backfilledPracticeCount: number;
  backfilledEverIncorrect: number;
  backfilledSyncReviewedAt: number;
  backfilledSyncParkedAt: number;
  strippedLegacyFields: number;
}

export interface MigrationResult {
  readonly status: "migrated" | "unchanged";
  readonly document: ProgressDocument;
  readonly stats: MigrationStats;
}

export type JsonMigrationResult =
  { readonly status: "corrupt"; readonly error: string } | (MigrationResult & { readonly json: string });

interface SettingsAccumulator {
  reviewSettings: ReviewSettings | null;
  sampling: SamplingPreferences;
}

interface MigrationContext {
  readonly signatures: Readonly<Record<string, string>> | null;
  readonly aliases: Readonly<Record<string, string>>;
  readonly settings: SettingsAccumulator;
  readonly stats: MigrationStats;
}

export function emptyStats(): MigrationStats {
  return {
    keptRecords: 0,
    remappedAliases: 0,
    unmatchedCourseRecordsKept: 0,
    resetCourseRecords: 0,
    droppedInvalidEntries: 0,
    removedPseudoRecords: 0,
    extractedReviewSettings: false,
    extractedSampling: false,
    backfilledPracticeCount: 0,
    backfilledEverIncorrect: 0,
    backfilledSyncReviewedAt: 0,
    backfilledSyncParkedAt: 0,
    strippedLegacyFields: 0
  };
}

function parsePositiveTimestamp(value: unknown): number | null {
  if (!isString(value) || !value) return null;
  const ms = Date.parse(value);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
}

function countActivityEvents(value: unknown): number {
  if (!isObject(value)) return 0;
  let total = 0;
  for (const events of Object.values(value)) {
    if (isObject(events)) total += Object.keys(events).length;
  }
  return total;
}

function inferPracticeCount(raw: Readonly<Dict<unknown>>): number {
  const recorded = isCount(raw["recordedPractices"]) ? raw["recordedPractices"] : 0;
  const attempts = isCount(raw["recallAttempts"])
    ? raw["recallAttempts"]
    : isCount(raw["attempts"])
      ? raw["attempts"]
      : 0;
  const seenFloor = isCalendarDate(raw["firstSeen"]) || isCalendarDate(raw["firstSeenDay"]) ? 1 : 0;
  return Math.max(recorded, attempts, countActivityEvents(raw["activityByDay"]), seenFloor);
}

function hasLegacyIncorrect(raw: Readonly<Dict<unknown>>): boolean {
  return (
    raw["hadIncorrectAnswer"] === true ||
    raw["lastResult"] === "incorrect" ||
    (isCount(raw["incorrectCount"]) && raw["incorrectCount"] > 0)
  );
}

function fallbackReviewedAt(raw: Readonly<Dict<unknown>>): number | null {
  return (
    parsePositiveTimestamp(raw["lastReviewedAt"]) ??
    parsePositiveTimestamp(raw["lastReviewed"]) ??
    parsePositiveTimestamp(raw["firstSeen"]) ??
    parsePositiveTimestamp(raw["firstSeenDay"])
  );
}

function fallbackParkedAt(raw: Readonly<Dict<unknown>>, syncReviewedAt: unknown): number | null {
  const direct = parsePositiveTimestamp(raw["parkedAt"]);
  if (direct !== null) return direct;
  if (raw["parked"] !== true) return null;
  if (isCount(syncReviewedAt) && syncReviewedAt > 0) return syncReviewedAt;
  return parsePositiveTimestamp(raw["firstSeen"]) ?? parsePositiveTimestamp(raw["firstSeenDay"]);
}

function backfillCountsAndFlags(raw: Readonly<Dict<unknown>>, enriched: Dict<unknown>, stats: MigrationStats): void {
  if (!isCalendarDate(raw["firstSeen"]) && isCalendarDate(raw["firstSeenDay"])) {
    enriched["firstSeen"] = raw["firstSeenDay"];
  }
  if (!isCount(raw["practiceCount"])) {
    const practiceCount = inferPracticeCount(raw);
    if (practiceCount > 0) {
      enriched["practiceCount"] = practiceCount;
      stats.backfilledPracticeCount += 1;
    }
  }
  if (raw["everIncorrect"] !== true && hasLegacyIncorrect(raw)) {
    enriched["everIncorrect"] = true;
    stats.backfilledEverIncorrect += 1;
  }
}

function backfillTimestamps(raw: Readonly<Dict<unknown>>, enriched: Dict<unknown>, stats: MigrationStats): void {
  if (!(isCount(raw["syncReviewedAt"]) && raw["syncReviewedAt"] > 0)) {
    const reviewedAt = fallbackReviewedAt(raw);
    if (reviewedAt !== null) {
      enriched["syncReviewedAt"] = reviewedAt;
      stats.backfilledSyncReviewedAt += 1;
    }
  }
  if (typeof raw["parked"] === "boolean" && !(isCount(raw["syncParkedAt"]) && raw["syncParkedAt"] > 0)) {
    const parkedAt = fallbackParkedAt(raw, enriched["syncReviewedAt"]);
    if (parkedAt !== null) {
      enriched["syncParkedAt"] = parkedAt;
      stats.backfilledSyncParkedAt += 1;
    }
  }
}

function migrateRecord(raw: Readonly<Dict<unknown>>, stats: MigrationStats): ProgressRecord {
  const enriched: Dict<unknown> = { ...raw };
  backfillCountsAndFlags(raw, enriched, stats);
  backfillTimestamps(raw, enriched, stats);
  for (const key of Object.keys(raw)) {
    if (!canonicalRecordKeys.has(key)) stats.strippedLegacyFields += 1;
  }
  return normalizeProgressRecord(enriched);
}

function extractPseudoRecord(entry: unknown, settings: SettingsAccumulator, stats: MigrationStats): void {
  stats.removedPseudoRecords += 1;
  if (!isObject(entry) || !isObject(entry["record"])) return;
  if (entry["signature"] === reviewSettingsSignature) {
    const extracted = decodeSavedReviewSettings(entry["record"]);
    if (!extracted) return;
    settings.reviewSettings = settings.reviewSettings
      ? latestReviewSettings(settings.reviewSettings, extracted)
      : extracted;
    stats.extractedReviewSettings = true;
    return;
  }
  if (entry["signature"] === scenarioSignature) {
    const extracted = decodeSamplingPreferences(entry["record"]);
    settings.sampling = mergeSamplingPreferences(settings.sampling, extracted).value;
    if (Object.keys(extracted).length > 0) stats.extractedSampling = true;
  }
}

function resolveSignature(id: string, signature: string, context: MigrationContext): string | null {
  if (context.signatures === null) return signature;
  const expected = context.signatures[id];
  if (signature === expected) return signature;
  if (expected !== undefined && Object.hasOwn(context.aliases, signature) && context.aliases[signature] === expected) {
    context.stats.remappedAliases += 1;
    return expected;
  }
  if (legacyResetSignatures[id] === signature) {
    context.stats.resetCourseRecords += 1;
    return null;
  }
  // v6 uploads could share the official course ID. Their signatures are the only evidence they have.
  context.stats.unmatchedCourseRecordsKept += 1;
  return signature;
}

function validRawDocument(rawDoc: unknown): {
  readonly raw: Readonly<Dict<unknown>>;
  readonly revision: number;
  readonly records: Readonly<Dict<unknown>>;
} {
  if (!isObject(rawDoc)) throw new Error("Progress document must be an object");
  const { revision, records } = rawDoc;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Progress document revision must be a positive safe integer");
  }
  if (!isObject(records)) throw new Error("Progress document records must be an object");
  return { raw: rawDoc, revision, records };
}

function migrateEntries(rawRecords: Readonly<Dict<unknown>>, context: MigrationContext): Record<string, ProgressEntry> {
  const migrated = emptyDict<ProgressEntry>();
  for (const [id, entry] of Object.entries(rawRecords)) {
    if (id.startsWith(pseudoRecordPrefix)) {
      extractPseudoRecord(entry, context.settings, context.stats);
      continue;
    }
    if (!isObject(entry) || !isString(entry["signature"]) || !entry["signature"] || !isObject(entry["record"])) {
      context.stats.droppedInvalidEntries += 1;
      continue;
    }
    const signature = resolveSignature(id, entry["signature"], context);
    if (signature === null) continue;
    migrated[id] = { signature, record: { ...migrateRecord(entry["record"], context.stats) } };
    context.stats.keptRecords += 1;
  }
  return migrated;
}

function migrateWithSignatures(
  rawDoc: unknown,
  signatures: Readonly<Record<string, string>> | null,
  aliases: Readonly<Record<string, string>>
): MigrationResult {
  const { raw, revision, records: rawRecords } = validRawDocument(rawDoc);
  const context: MigrationContext = {
    signatures,
    aliases,
    settings: {
      reviewSettings: decodeSavedReviewSettings(raw["reviewSettings"]),
      sampling: mergeSamplingPreferences(defaultSamplingPreferences(), decodeSamplingPreferences(raw["sampling"])).value
    },
    stats: emptyStats()
  };
  const records = migrateEntries(rawRecords, context);
  const { reviewSettings, sampling } = context.settings;
  const candidate: ProgressDocument = {
    revision,
    records,
    ...updatedProgressSettings(reviewSettings, sampling)
  };
  const unchanged = JSON.stringify(candidate) === JSON.stringify(raw);
  if (!unchanged && revision === Number.MAX_SAFE_INTEGER) {
    throw new Error("Progress document revision cannot be incremented");
  }
  const document: ProgressDocument = unchanged ? candidate : { ...candidate, revision: revision + 1 };
  return { status: unchanged ? "unchanged" : "migrated", document, stats: context.stats };
}

export function migrateProgressDocument(
  rawDoc: unknown,
  bank: Bank,
  legacyAliases: Readonly<Record<string, string>> = legacySignatureAliases
): MigrationResult {
  return migrateWithSignatures(rawDoc, questionSignatures(bank.questions), legacyAliases);
}

/** Migrates `@study/*` pseudo-records and record fields for a custom bank without pruning unknown question ids. */
export function migrateCustomBankDocument(rawDoc: unknown): MigrationResult {
  return migrateWithSignatures(rawDoc, null, {});
}

export function migrateProgressJson(
  text: string,
  bank: Bank | null,
  legacyAliases: Readonly<Record<string, string>> = legacySignatureAliases
): JsonMigrationResult {
  const parsed = parseJson(text);
  if (!parsed.ok) return { status: "corrupt", error: "Invalid JSON" };
  try {
    const result =
      bank === null
        ? migrateCustomBankDocument(parsed.value)
        : migrateProgressDocument(parsed.value, bank, legacyAliases);
    const json = JSON.stringify(result.document);
    parseSavedProgress(json);
    return { ...result, json };
  } catch (error) {
    return { status: "corrupt", error: error instanceof Error ? error.message : String(error) };
  }
}
