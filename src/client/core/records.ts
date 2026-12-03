// Merge rules for the synced data of one profile: question records, the review schedule and the sampling choice.
// Every function is pure and returns new objects, so a merge never changes its inputs.
import { isBoolean, isCalendarDate, isCount, isObject, isOneOf, type Dict } from "../../shared/decode.ts";
import { stableStringify } from "./fingerprint.ts";
import type {
  ActivityType,
  ProgressRecord,
  ReviewResult,
  ReviewSettings,
  SamplingPreference,
  SamplingPreferences
} from "./types.ts";

/** Growing review intervals in days; the last one is the default and the largest maximum. */
export const intervals = [2, 4, 7, 14, 21] as const;
export const maximumFixedInterval = 365;
const maximumGrowingInterval: number = intervals[4];
/** The per-day maps keep this many days. */
export const recallTrendDays = 7;
export const activityTypes: readonly ActivityType[] = ["new", "recall", "retry"];
const reviewResults: readonly ReviewResult[] = ["correct", "incorrect", "needs-review", "self-assessed", "assisted"];
const dateFields = ["firstSeen", "firstSeenDay", "lastReviewed", "due"] as const;
const countFields = [
  "stage",
  "recallStreak",
  "recallAttempts",
  "recallCorrect",
  "practiceCount",
  "syncReviewedAt",
  "syncParkedAt",
  "reviewRequestedAt"
] as const;

export const defaultReviewSettings: ReviewSettings = Object.freeze({
  mode: "growing",
  days: maximumGrowingInterval,
  retry: true,
  updatedAt: 0
});

/** Monotonic millisecond timestamp, strictly above `previous` and at least `floor`. */
export function nextStamp(now: number, previous = 0, floor = 0): number {
  return Math.max(now, previous + 1, floor);
}

export function hadIncorrectAnswer(
  record: Readonly<Pick<ProgressRecord, "everIncorrect" | "lastResult">> | undefined
): boolean {
  return record?.everIncorrect === true || record?.lastResult === "incorrect";
}

const isFirstRecall = (value: unknown): value is [number, boolean] =>
  Array.isArray(value) && value.length === 2 && isCount(value[0]) && value[0] > 0 && isBoolean(value[1]);

const lastDays = <T>(byDay: Dict<T>): Dict<T> =>
  Object.fromEntries(
    Object.entries(byDay)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .slice(-recallTrendDays)
  );

/** The first recall attempt per day (on a tie the incorrect one), for the last seven days. */
export function mergeFirstRecalls(...sources: unknown[]): Dict<[number, boolean]> {
  const byDay: Dict<[number, boolean]> = {};
  for (const source of sources) {
    for (const [day, attempt] of Object.entries(isObject(source) ? source : {})) {
      if (!isCalendarDate(day) || !isFirstRecall(attempt)) continue;
      const previous = byDay[day];
      if (!previous || attempt[0] < previous[0] || (attempt[0] === previous[0] && !attempt[1]))
        byDay[day] = [attempt[0], attempt[1]];
    }
  }
  return lastDays(byDay);
}

function addActivity(byDay: Dict<Dict<ActivityType>>, day: string, events: Readonly<Dict<unknown>>): void {
  for (const [id, type] of Object.entries(events)) {
    if (/^[a-z0-9-]{1,48}$/.test(id) && isOneOf(activityTypes, type)) (byDay[day] ??= {})[id] = type;
  }
}

/** Attempt id → activity type per day, for the last seven days. */
export function mergeStudyActivity(...sources: unknown[]): Dict<Dict<ActivityType>> {
  const byDay: Dict<Dict<ActivityType>> = {};
  for (const source of sources) {
    for (const [day, events] of Object.entries(isObject(source) ? source : {})) {
      if (isCalendarDate(day) && isObject(events)) addActivity(byDay, day, events);
    }
  }
  return lastDays(byDay);
}

function copyScalars(record: ProgressRecord, source: Readonly<Dict<unknown>>): void {
  for (const name of dateFields) {
    const value = source[name];
    if (typeof value === "string" && isCalendarDate(value)) record[name] = value;
  }
  for (const name of countFields) {
    const value = source[name];
    if (isCount(value)) record[name] = value;
  }
}

function copyHistory(record: ProgressRecord, source: Readonly<Dict<unknown>>): void {
  const { lastResult, parked, firstRecallByDay, activityByDay } = source;
  if (isOneOf(reviewResults, lastResult)) record.lastResult = lastResult;
  if (isBoolean(parked)) record.parked = parked;
  if (source["everIncorrect"] === true || lastResult === "incorrect") record.everIncorrect = true;
  const recalls = firstRecallByDay ? mergeFirstRecalls(firstRecallByDay) : {};
  if (Object.keys(recalls).length) record.firstRecallByDay = recalls;
  const activity = activityByDay ? mergeStudyActivity(activityByDay) : {};
  if (Object.keys(activity).length) record.activityByDay = activity;
}

/** Keeps exactly the known fields with valid values, in a fixed order (the order the sync upload sends). */
export function normalizeProgressRecord(source: Readonly<Dict<unknown>>): ProgressRecord {
  const record: ProgressRecord = {};
  copyScalars(record, source);
  copyHistory(record, source);
  return record;
}

const reviewedAt = (record: ProgressRecord) => record.syncReviewedAt || Date.parse(record.lastReviewed || "") || 0;
const earliest = (...values: (string | undefined)[]) => values.filter(Boolean).sort()[0];

/** The later review wins; on a tie, the record with more attempts. */
function reviewWinner(local: ProgressRecord, incoming: ProgressRecord): ProgressRecord {
  const localTime = reviewedAt(local);
  const remoteTime = reviewedAt(incoming);
  const remoteWins =
    remoteTime > localTime ||
    (remoteTime === localTime && (incoming.recallAttempts || 0) > (local.recallAttempts || 0));
  return remoteWins ? incoming : local;
}

/** A failure on the day both sides last reviewed resets the streak and keeps the earlier due day. */
function mergeSameDay(merged: ProgressRecord, local: ProgressRecord, incoming: ProgressRecord): void {
  const sameDay = Boolean(local.lastReviewed) && local.lastReviewed === incoming.lastReviewed;
  if (!sameDay || (local.recallStreak !== 0 && incoming.recallStreak !== 0)) return;
  merged.recallStreak = 0;
  merged.stage = 0;
  const due = earliest(local.due, incoming.due);
  if (due !== undefined) merged.due = due;
  else delete merged.due;
}

/** The parked flag of the record that parked or unparked last; an unset flag takes the other side's. */
function mergeParked(merged: ProgressRecord, local: ProgressRecord, incoming: ProgressRecord): void {
  const remoteWins =
    (incoming.syncParkedAt || 0) > (local.syncParkedAt || 0) ||
    (local.parked === undefined && incoming.parked !== undefined);
  const source = remoteWins ? incoming : local;
  if (typeof source.parked !== "boolean") return;
  merged.parked = source.parked;
  if (source.syncParkedAt) merged.syncParkedAt = source.syncParkedAt;
}

function mergeRequestsAndMistakes(merged: ProgressRecord, local: ProgressRecord, incoming: ProgressRecord): void {
  const requestTime = Math.max(local.reviewRequestedAt || 0, incoming.reviewRequestedAt || 0);
  if (requestTime) merged.reviewRequestedAt = requestTime;
  if (hadIncorrectAnswer(local) || hadIncorrectAnswer(incoming)) merged.everIncorrect = true;
}

function mergeDays(merged: ProgressRecord, local: ProgressRecord, incoming: ProgressRecord): void {
  if (local.firstRecallByDay || incoming.firstRecallByDay)
    merged.firstRecallByDay = mergeFirstRecalls(local.firstRecallByDay, incoming.firstRecallByDay);
  if (local.activityByDay || incoming.activityByDay)
    merged.activityByDay = mergeStudyActivity(local.activityByDay, incoming.activityByDay);
  const practices = Math.max(local.practiceCount || 0, incoming.practiceCount || 0);
  if (practices) merged.practiceCount = practices;
}

/**
 * One question's record from two devices or tabs: the later review wins (on a tie, more attempts), a same-day
 * failure resets the streak, the earliest first sight is kept, and the counters and per-day maps combine.
 */
export function mergeProgressRecords(local: ProgressRecord | undefined, incoming: ProgressRecord): ProgressRecord {
  if (!local) return structuredClone(incoming);
  const merged = structuredClone(reviewWinner(local, incoming));
  mergeSameDay(merged, local, incoming);
  const firstSeen = earliest(local.firstSeen, incoming.firstSeen);
  if (firstSeen) {
    merged.firstSeen = firstSeen;
    merged.firstSeenDay = firstSeen;
  }
  mergeParked(merged, local, incoming);
  mergeRequestsAndMistakes(merged, local, incoming);
  mergeDays(merged, local, incoming);
  return merged;
}

export const sameRecord = (left: ProgressRecord | undefined, right: ProgressRecord | undefined): boolean =>
  stableStringify(left) === stableStringify(right);

export function reviewDaysLimit(mode: string): number {
  return mode === "fixed" ? maximumFixedInterval : maximumGrowingInterval;
}

/** Review settings a user saved: valid days for the mode and a save time; the defaults (time 0) never qualify. */
export function decodeSavedReviewSettings(value: unknown): ReviewSettings | null {
  if (!isObject(value)) return null;
  const { mode, days, retry, updatedAt } = value;
  if (!isOneOf(["fixed", "growing"], mode) || !isCount(days) || days < 1 || days > reviewDaysLimit(mode)) return null;
  if (!isBoolean(retry) || !isCount(updatedAt) || updatedAt <= 0) return null;
  return { mode, days, retry, updatedAt };
}

export function latestReviewSettings(current: ReviewSettings, incoming: ReviewSettings): ReviewSettings {
  if (incoming.updatedAt !== current.updatedAt) return incoming.updatedAt > current.updatedAt ? incoming : current;
  return stableStringify(incoming) > stableStringify(current) ? incoming : current;
}

export function defaultSamplingPreferences(): SamplingPreferences {
  return { sampling: { enabled: true, updatedAt: 0 }, examSamples: { enabled: true, updatedAt: 0 } };
}

/** The valid parts of an incoming sampling choice; anything else is ignored. */
export function decodeSamplingPreferences(value: unknown): Partial<SamplingPreferences> {
  const decode = (preference: unknown): SamplingPreference | null =>
    isObject(preference) && isBoolean(preference["enabled"]) && isCount(preference["updatedAt"])
      ? { enabled: preference["enabled"], updatedAt: preference["updatedAt"] }
      : null;
  const fields = isObject(value) ? value : {};
  const sampling = decode(fields["sampling"]);
  const examSamples = decode(fields["examSamples"]);
  const decoded: { sampling?: SamplingPreference; examSamples?: SamplingPreference } = {};
  if (sampling) decoded.sampling = sampling;
  if (examSamples) decoded.examSamples = examSamples;
  return decoded;
}

const wins = (incoming: SamplingPreference | undefined, current: SamplingPreference): incoming is SamplingPreference =>
  incoming !== undefined &&
  (incoming.updatedAt > current.updatedAt ||
    (incoming.updatedAt > 0 && incoming.updatedAt === current.updatedAt && !incoming.enabled && current.enabled));

/** The later choice wins; at the same time, turning sampling off wins. */
export function mergeSamplingPreferences(
  current: SamplingPreferences,
  incoming: Partial<SamplingPreferences>
): { readonly value: SamplingPreferences; readonly changed: boolean } {
  const sampling = wins(incoming.sampling, current.sampling) ? incoming.sampling : current.sampling;
  const examSamples = wins(incoming.examSamples, current.examSamples) ? incoming.examSamples : current.examSamples;
  const changed = sampling !== current.sampling || examSamples !== current.examSamples;
  return { value: changed ? { sampling, examSamples } : current, changed };
}
