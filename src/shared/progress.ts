import { invalid, isBoolean, isCount, isObject, isOneOf, ok, type Dict, type Result } from "./decode.ts";

export const progressApiPath = "/api/progress";

/** Only the app of this progress version may save; older tabs get a 410 and reload. */
export const currentProgressVersion = "7";

/**
 * The main bank of this release: saves to it need this revision. Kept here rather than read from questions.json,
 * which would put the whole bank into the Netlify function; `tests/content/bank.test.ts` pins it to questions.json.
 */
export const currentBank = { id: "tum-entrepreneurship-study-ws2627-reviewed", revision: "76857699af301890" } as const;

export type BankIdentity = Readonly<{ id: string; revision: string }>;

export const intervals = [2, 4, 7, 14, 21] as const;
export const maximumFixedInterval = 365;
const maximumGrowingInterval: number = intervals[4];
const reviewModes = ["fixed", "growing"] as const;
const documentKeys = new Set(["revision", "records", "reviewSettings", "sampling"]);
const invalidIdCharacters = /[\p{Cc}\p{Cs}]/u;
const objectPropertyNames = new Set(Object.getOwnPropertyNames(Object.prototype));

export function isProgressId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= 256 && value.trim().length > 0 && !invalidIdCharacters.test(value)
  );
}

export function isProgressRecordId(value: unknown): value is string {
  return isProgressId(value) && !objectPropertyNames.has(value) && !value.startsWith("@study/");
}

export interface ReviewSettings {
  readonly mode: (typeof reviewModes)[number];
  readonly days: number;
  readonly retry: boolean;
  readonly updatedAt: number;
}

export interface SamplingPreference {
  readonly enabled: boolean;
  readonly updatedAt: number;
}

export interface SamplingPreferences {
  readonly sampling: SamplingPreference;
  readonly examSamples: SamplingPreference;
}

export const defaultReviewSettings: ReviewSettings = Object.freeze({
  mode: "growing",
  days: maximumGrowingInterval,
  retry: true,
  updatedAt: 0
});

export function reviewDaysLimit(mode: ReviewSettings["mode"]): number {
  return mode === "fixed" ? maximumFixedInterval : maximumGrowingInterval;
}

export function decodeSavedReviewSettings(value: unknown): ReviewSettings | null {
  if (!isObject(value) || Object.keys(value).length !== 4) return null;
  const { mode, days, retry, updatedAt } = value;
  if (!isOneOf(reviewModes, mode) || !isCount(days) || days < 1 || days > reviewDaysLimit(mode)) return null;
  if (!isBoolean(retry) || !isCount(updatedAt) || updatedAt <= 0) return null;
  return { mode, days, retry, updatedAt };
}

export function defaultSamplingPreferences(): SamplingPreferences {
  return { sampling: { enabled: true, updatedAt: 0 }, examSamples: { enabled: true, updatedAt: 0 } };
}

function decodeSamplingPreference(value: unknown): SamplingPreference | null {
  if (!isObject(value) || Object.keys(value).length !== 2) return null;
  const { enabled, updatedAt } = value;
  return isBoolean(enabled) && isCount(updatedAt) ? { enabled, updatedAt } : null;
}

export function decodeSamplingPreferences(value: unknown): Partial<SamplingPreferences> {
  const fields = isObject(value) ? value : {};
  const sampling = decodeSamplingPreference(fields["sampling"]);
  const examSamples = decodeSamplingPreference(fields["examSamples"]);
  const decoded: { sampling?: SamplingPreference; examSamples?: SamplingPreference } = {};
  if (sampling) decoded.sampling = sampling;
  if (examSamples) decoded.examSamples = examSamples;
  return decoded;
}

export function decodeSavedSamplingPreferences(value: unknown): SamplingPreferences | null {
  if (!isObject(value) || Object.keys(value).length !== 2) return null;
  const sampling = decodeSamplingPreference(value["sampling"]);
  const examSamples = decodeSamplingPreference(value["examSamples"]);
  return sampling && examSamples ? { sampling, examSamples } : null;
}

export interface ProgressEntry {
  signature: string;
  record: Record<string, unknown>;
}

export interface ProgressDocumentBody {
  records: Record<string, ProgressEntry>;
  reviewSettings?: ReviewSettings;
  sampling?: SamplingPreferences;
}

export interface ProgressDocument extends ProgressDocumentBody {
  revision: number;
}

/** The sync GET body: `records` stays raw, so an upload preserves entries for other banks or cards this client skips. */
export interface SyncProgressDocument {
  readonly revision: number;
  readonly records: Readonly<Dict<unknown>>;
  readonly reviewSettings?: ReviewSettings;
  readonly sampling?: SamplingPreferences;
}

function decodeOptionalSettings(
  value: Readonly<Dict<unknown>>
): Result<{ readonly reviewSettings?: ReviewSettings; readonly sampling?: SamplingPreferences }> {
  const reviewSettings =
    value["reviewSettings"] === undefined ? undefined : decodeSavedReviewSettings(value["reviewSettings"]);
  const sampling = value["sampling"] === undefined ? undefined : decodeSavedSamplingPreferences(value["sampling"]);
  if (reviewSettings === null || sampling === null) return invalid("Invalid sync response");
  return ok({
    ...(reviewSettings !== undefined && { reviewSettings }),
    ...(sampling !== undefined && { sampling })
  });
}

export function decodeProgressDocument(value: unknown): Result<SyncProgressDocument> {
  if (!isObject(value) || !Object.keys(value).every(key => documentKeys.has(key)))
    return invalid("Invalid sync response");
  const { revision, records } = value;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 || !isObject(records))
    return invalid("Invalid sync response");
  const settings = decodeOptionalSettings(value);
  return settings.ok ? ok({ revision, records, ...settings.value }) : settings;
}
