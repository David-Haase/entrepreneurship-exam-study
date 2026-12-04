import {
  emptyDict,
  invalid,
  isObject,
  isString,
  isStringDict,
  ok,
  type Dict,
  type Result
} from "../../shared/decode.ts";
import type { BankIndex } from "./bank.ts";
import {
  decodeSamplingPreferences,
  decodeSavedReviewSettings,
  latestReviewSettings,
  mergeProgressRecords,
  mergeSamplingPreferences,
  normalizeProgressRecord,
  sameRecord
} from "./records.ts";
import type { ProgressRecord, ReviewSettings, SamplingPreferences } from "./types.ts";

// Pseudo-records travel beside question records so older clients preserve them on upload.
const reviewSettingsSignature = "study-review-settings/v1";
const scenarioRecordId = "@study/scenario-samples";
const scenarioSignature = "study-scenario-samples/v1";

export type Records = Readonly<Dict<ProgressRecord>>;

export interface ProgressData {
  readonly records: Records;
  readonly reviewSettings: ReviewSettings;
  readonly sampling: SamplingPreferences;
}

export interface IncomingProgress {
  readonly records: readonly (readonly [string, ProgressRecord])[];
  readonly reviewSettings: ReviewSettings | null;
  readonly sampling: Partial<SamplingPreferences>;
}

export interface MergeResult {
  readonly data: ProgressData;
  readonly changed: boolean;
  readonly matched: number;
  readonly settingsChanged: boolean;
  readonly samplingChanged: boolean;
}

export interface StoredProgress {
  readonly records: Readonly<Dict<Readonly<Dict<unknown>>>>;
  readonly reviewSettings: ReviewSettings | null;
  readonly questionSignatures: Readonly<Dict<string>>;
  readonly bankRevision: string | null;
}

export interface SnapshotEntry {
  readonly signature: string;
  readonly record: ProgressRecord | ReviewSettings | SamplingPreferences;
}

function mergeRecordSets(local: Records, incoming: IncomingProgress["records"]): { value: Records; changed: boolean } {
  const merged = emptyDict<ProgressRecord>();
  for (const [id, record] of Object.entries(local)) merged[id] = record;
  let changed = false;
  for (const [id, record] of incoming) {
    const next = mergeProgressRecords(merged[id], record);
    if (sameRecord(merged[id], next)) continue;
    merged[id] = next;
    changed = true;
  }
  return { value: changed ? merged : local, changed };
}

export function mergeProgressData(local: ProgressData, incoming: IncomingProgress): MergeResult {
  const records = mergeRecordSets(local.records, incoming.records);
  const reviewSettings = incoming.reviewSettings
    ? latestReviewSettings(local.reviewSettings, incoming.reviewSettings)
    : local.reviewSettings;
  const sampling = mergeSamplingPreferences(local.sampling, incoming.sampling);
  const settingsChanged = reviewSettings !== local.reviewSettings;
  return {
    data: { records: records.value, reviewSettings, sampling: sampling.value },
    changed: records.changed || settingsChanged || sampling.changed,
    matched: incoming.records.length,
    settingsChanged,
    samplingChanged: sampling.changed
  };
}

const isAbsent = (value: unknown): value is null | undefined => value === undefined || value === null;

function storedRecords(value: unknown): Result<Readonly<Dict<Readonly<Dict<unknown>>>>> {
  if (isAbsent(value)) return ok(emptyDict());
  if (!isObject(value) || !Object.values(value).every(isObject))
    return invalid("Stored progress records are not objects.", "records");
  return ok(recordsOf(value));
}

function storedSignatures(value: unknown): Result<Readonly<Dict<string>>> {
  if (isAbsent(value)) return ok(emptyDict());
  if (!isStringDict(value)) return invalid("Stored question signatures are not strings.", "questionSignatures");
  const out = emptyDict<string>();
  for (const [id, signature] of Object.entries(value)) out[id] = signature;
  return ok(out);
}

function storedRevision(value: unknown): Result<string | null> {
  if (isAbsent(value) || value === "") return ok(null);
  return isString(value) ? ok(value) : invalid("The stored bank revision is not a string.", "bankRevision");
}

export function decodeStoredProgress(value: unknown): Result<StoredProgress> {
  if (!isObject(value)) return invalid("Stored progress is not an object.");
  const records = storedRecords(value["records"]);
  const questionSignatures = storedSignatures(value["questionSignatures"]);
  const bankRevision = storedRevision(value["bankRevision"]);
  if (!records.ok) return records;
  if (!questionSignatures.ok) return questionSignatures;
  if (!bankRevision.ok) return bankRevision;
  return ok({
    records: records.value,
    reviewSettings: decodeSavedReviewSettings(value["reviewSettings"]),
    questionSignatures: questionSignatures.value,
    bankRevision: bankRevision.value
  });
}

function recordsOf(records: Readonly<Dict<unknown>>): Readonly<Dict<Readonly<Dict<unknown>>>> {
  const out = emptyDict<Readonly<Dict<unknown>>>();
  for (const [id, record] of Object.entries(records)) {
    if (isObject(record)) out[id] = record;
  }
  return out;
}

export function storedToIncoming(stored: StoredProgress, bank: BankIndex): IncomingProgress {
  const records = Object.entries(stored.records).flatMap(([id, record]) =>
    bank.byId.has(id) && stored.questionSignatures[id] === bank.signatures[id]
      ? [[id, normalizeProgressRecord(record)] as const]
      : []
  );
  return { records, reviewSettings: stored.reviewSettings, sampling: {} };
}

export function snapshotToIncoming(entries: Readonly<Dict<unknown>>, bank: BankIndex): IncomingProgress {
  const records = Object.entries(entries).flatMap(([id, item]) =>
    bank.byId.has(id) && isObject(item) && item["signature"] === bank.signatures[id] && isObject(item["record"])
      ? [[id, normalizeProgressRecord(item["record"])] as const]
      : []
  );
  const settings = entries[bank.reviewSettingsRecordId];
  const samples = entries[scenarioRecordId];
  return {
    records,
    reviewSettings:
      isObject(settings) && settings["signature"] === reviewSettingsSignature
        ? decodeSavedReviewSettings(settings["record"])
        : null,
    sampling:
      bank.isCourseBank && isObject(samples) && samples["signature"] === scenarioSignature
        ? decodeSamplingPreferences(samples["record"])
        : {}
  };
}

export function progressSnapshot(data: ProgressData, bank: BankIndex): Dict<SnapshotEntry> {
  const snapshot = emptyDict<SnapshotEntry>();
  for (const [id, record] of Object.entries(data.records)) {
    const signature = bank.signatures[id];
    if (bank.byId.has(id) && signature !== undefined)
      snapshot[id] = { signature, record: normalizeProgressRecord({ ...record }) };
  }
  if (data.reviewSettings.updatedAt) {
    snapshot[bank.reviewSettingsRecordId] = { signature: reviewSettingsSignature, record: data.reviewSettings };
  }
  const { sampling, examSamples } = data.sampling;
  if (bank.isCourseBank && (sampling.updatedAt || examSamples.updatedAt))
    snapshot[scenarioRecordId] = { signature: scenarioSignature, record: data.sampling };
  return snapshot;
}

// Tabs compare localStorage text directly to skip re-reads, so the top-level key order must stay fixed.
export function storedProgressText(data: Pick<ProgressData, "records" | "reviewSettings">, bank: BankIndex): string {
  const { records, reviewSettings } = data;
  return JSON.stringify({ records, reviewSettings, questionSignatures: bank.signatures, bankRevision: bank.revision });
}

export interface ProgressFile {
  readonly schemaVersion: 1;
  readonly bank: string;
  readonly records: Readonly<Dict<unknown>>;
}

export function decodeProgressFile(value: unknown, bankId: string): Result<ProgressFile> {
  if (!isObject(value) || value["schemaVersion"] !== 1 || value["bank"] !== bankId || !isObject(value["records"]))
    return invalid("Choose a progress file for the current question bank.");
  return ok({ schemaVersion: 1, bank: bankId, records: value["records"] });
}
