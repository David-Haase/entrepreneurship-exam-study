import { isBoolean, isCalendarDate, isCount, isObject, type Dict } from "../../shared/decode.ts";
import type { ProgressRecord, ReadonlyRecord } from "./types.ts";

export const scoreHistoryDays = 7;

export type ScoredAttempt = [time: number, correct: boolean];
export interface ScoreHistory {
  days: Dict<Dict<ScoredAttempt>>;
  archivedThrough?: string;
  legacyThrough?: string;
}

export interface Score {
  attempts: number;
  correct: number;
}

function isScoredAttempt(value: unknown): value is ScoredAttempt {
  return Array.isArray(value) && value.length === 2 && isCount(value[0]) && value[0] > 0 && isBoolean(value[1]);
}

function decodeDay(value: unknown): Dict<ScoredAttempt> {
  const attempts: Dict<ScoredAttempt> = {};
  for (const [id, attempt] of Object.entries(isObject(value) ? value : {})) {
    if (/^[a-z0-9-]{1,48}$/.test(id) && isScoredAttempt(attempt)) attempts[id] = [...attempt];
  }
  return attempts;
}

export function decodeScoreHistory(value: unknown): ScoreHistory | undefined {
  if (!isObject(value) || !isObject(value.days)) return undefined;
  const history: ScoreHistory = { days: {} };
  if (isCalendarDate(value.legacyThrough)) history.legacyThrough = value.legacyThrough;
  if (isCalendarDate(value.archivedThrough)) history.archivedThrough = value.archivedThrough;
  for (const [day, raw] of Object.entries(value.days)) {
    if (!isCalendarDate(day) || day <= (history.archivedThrough ?? "")) continue;
    const attempts = decodeDay(raw);
    if (Object.keys(attempts).length) history.days[day] = attempts;
  }
  trimHistory(history);
  return history;
}

function trimHistory(history: ScoreHistory): void {
  const dates = Object.keys(history.days).sort();
  const lastArchived = dates[dates.length - scoreHistoryDays - 1];
  if (!lastArchived) return;
  history.archivedThrough = lastArchived;
  history.days = Object.fromEntries(Object.entries(history.days).filter(([day]) => day > lastArchived));
}

function initializeHistory(record: ProgressRecord): ScoreHistory {
  const history: ScoreHistory = { days: {} };
  if (record.recallAttempts && record.lastReviewed) history.legacyThrough = record.lastReviewed;
  return history;
}

export function addScoredAttempt(record: ProgressRecord, day: string, id: string, attempt: ScoredAttempt): void {
  const history = (record.scoreHistory ??= initializeHistory(record));
  record.recallAttempts = (record.recallAttempts ?? 0) + 1;
  if (attempt[1]) record.recallCorrect = (record.recallCorrect ?? 0) + 1;
  if (day > (history.archivedThrough ?? "")) (history.days[day] ??= {})[id] = attempt;
  trimHistory(history);
}

export function countScoredAttempts(attempts: Iterable<readonly [number, boolean]>): Score {
  const score: Score = { attempts: 0, correct: 0 };
  for (const [, correct] of attempts) {
    score.attempts += 1;
    if (correct) score.correct += 1;
  }
  return score;
}

function scoreAfter(record: ReadonlyRecord, day: string): Score {
  const score: Score = { attempts: 0, correct: 0 };
  for (const [date, events] of Object.entries(record.scoreHistory?.days ?? {})) {
    if (date <= day) continue;
    const part = countScoredAttempts(Object.values(events));
    score.attempts += part.attempts;
    score.correct += part.correct;
  }
  return score;
}

export function scoreThrough(record: ReadonlyRecord, day: string): Score {
  const retained = scoreAfter(record, day);
  const attempts = Math.max(0, (record.recallAttempts ?? 0) - retained.attempts);
  const correct = Math.max(0, (record.recallCorrect ?? 0) - retained.correct);
  return { attempts, correct: Math.min(attempts, correct) };
}

function latestDay(left: string | undefined, right: string | undefined): string {
  const first = left ?? "";
  const second = right ?? "";
  return first >= second ? first : second;
}

export function undatedScoreThrough(record: ReadonlyRecord): string {
  const history = record.scoreHistory;
  return history ? latestDay(history.legacyThrough, history.archivedThrough) : (record.lastReviewed ?? "");
}

function mergeDay(target: Dict<ScoredAttempt>, attempts: Readonly<Dict<ScoredAttempt>>): void {
  for (const [id, attempt] of Object.entries(attempts)) {
    const existing = Object.hasOwn(target, id) ? target[id] : undefined;
    if (!existing || attempt[0] < existing[0] || (attempt[0] === existing[0] && !attempt[1])) target[id] = [...attempt];
  }
}

function combineDays(left: ProgressRecord, right: ProgressRecord, archivedThrough: string): ScoreHistory {
  const history: ScoreHistory = { days: {} };
  if (archivedThrough) history.archivedThrough = archivedThrough;
  for (const record of [left, right]) {
    for (const [day, attempts] of Object.entries(record.scoreHistory?.days ?? {})) {
      if (day > archivedThrough) mergeDay((history.days[day] ??= {}), attempts);
    }
  }
  return history;
}

function hasMoreRecordedAttempts(left: Score, right: Score): boolean {
  return left.attempts > right.attempts || (left.attempts === right.attempts && left.correct > right.correct);
}

function legacyPrefix(record: ProgressRecord, history: ScoreHistory, archive: string): Score {
  const score = scoreThrough(record, archive);
  if (record.scoreHistory || !record.activityByDay) return score;
  for (const [day, attempts] of Object.entries(history.days)) {
    const activity = record.activityByDay[day];
    if (!activity) continue;
    const shared = countScoredAttempts(
      Object.entries(attempts)
        .filter(([id]) => Object.hasOwn(activity, id))
        .map(([, attempt]) => attempt)
    );
    score.attempts = Math.max(0, score.attempts - shared.attempts);
    score.correct = Math.max(0, Math.min(score.attempts, score.correct - shared.correct));
  }
  return score;
}

export function mergeScoreHistory(merged: ProgressRecord, other: ProgressRecord): void {
  if (!merged.scoreHistory && !other.scoreHistory) return;
  const archive = latestDay(merged.scoreHistory?.archivedThrough, other.scoreHistory?.archivedThrough);
  const history = combineDays(merged, other, archive);
  const base = legacyPrefix(merged, history, archive);
  const otherBase = legacyPrefix(other, history, archive);
  // Archived records no longer carry event IDs. Prefer the larger cumulative
  // prefix, then add each retained event exactly once.
  const useOther = hasMoreRecordedAttempts(otherBase, base);
  const source = useOther ? other : merged;
  const undated = source.scoreHistory ? source.scoreHistory.legacyThrough : source.lastReviewed;
  if (undated) history.legacyThrough = undated;
  const older = useOther ? otherBase : base;
  const recent = countScoredAttempts(Object.values(history.days).flatMap(day => Object.values(day)));
  merged.recallAttempts = older.attempts + recent.attempts;
  merged.recallCorrect = older.correct + recent.correct;
  trimHistory(history);
  merged.scoreHistory = history;
}
