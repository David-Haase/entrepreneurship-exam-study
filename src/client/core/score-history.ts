import { isBoolean, isCalendarDate, isCount, isObject, type Dict } from "../../shared/decode.ts";
import type { ProgressRecord, ReadonlyRecord } from "./types.ts";

export const scoreHistoryDays = 7;

export type ScoredAttempt = [time: number, correct: boolean];
export interface Score {
  attempts: number;
  correct: number;
}

interface Carry extends Score {
  through?: string;
}

export interface ScoreHistory {
  carry: Carry;
  days: Dict<ScoredAttempt[]>;
}

function isScoredAttempt(value: unknown): value is ScoredAttempt {
  return Array.isArray(value) && value.length === 2 && isCount(value[0]) && value[0] > 0 && isBoolean(value[1]);
}

export function scoreForAttempts(attempts: readonly (readonly [number, boolean])[]): Score {
  return { attempts: attempts.length, correct: attempts.filter(([, correct]) => correct).length };
}

export function carriedScore(record: ReadonlyRecord): Readonly<Carry> {
  if (record.scoreHistory) return record.scoreHistory.carry;
  const attempts = record.recallAttempts ?? 0;
  const correct = Math.min(attempts, record.recallCorrect ?? 0);
  return { attempts, correct, ...(record.lastReviewed && { through: record.lastReviewed }) };
}

function compact(history: ScoreHistory): void {
  const oldest = Object.keys(history.days).sort().slice(0, -scoreHistoryDays);
  if (!oldest.length) return;
  const { carry, days } = history;
  for (const day of oldest) {
    const score = scoreForAttempts(days[day] ?? []);
    carry.attempts += score.attempts;
    carry.correct += score.correct;
    if (!carry.through || day > carry.through) carry.through = day;
  }
  history.days = Object.fromEntries(Object.entries(days).filter(([day]) => !oldest.includes(day)));
}

function decodeCarry(value: unknown): Carry | undefined {
  if (!isObject(value) || !isCount(value.attempts) || !isCount(value.correct) || value.correct > value.attempts)
    return undefined;
  return {
    attempts: value.attempts,
    correct: value.correct,
    ...(isCalendarDate(value.through) && { through: value.through })
  };
}

export function decodeScoreHistory(value: unknown): ScoreHistory | undefined {
  if (!isObject(value) || !isObject(value.days)) return undefined;
  const carry = decodeCarry(value.carry);
  if (!carry) return undefined;
  const history: ScoreHistory = { carry, days: {} };
  for (const [day, raw] of Object.entries(value.days)) {
    if (!isCalendarDate(day) || !Array.isArray(raw)) continue;
    const attempts = raw.filter(isScoredAttempt).map(([time, correct]): ScoredAttempt => [time, correct]);
    if (attempts.length) history.days[day] = attempts;
  }
  compact(history);
  return history;
}

export function applyScoreHistory(record: ProgressRecord, history: ScoreHistory): void {
  record.scoreHistory = history;
  const total = scoreForAttempts(Object.values(history.days).flat());
  // Keep the existing counters as projections for review, sampling and saved progress.
  record.recallAttempts = history.carry.attempts + total.attempts;
  record.recallCorrect = history.carry.correct + total.correct;
}

export function addScoredAttempt(record: ProgressRecord, day: string, attempt: ScoredAttempt): void {
  const history = record.scoreHistory ?? { carry: { ...carriedScore(record) }, days: {} };
  (history.days[day] ??= []).push(attempt);
  compact(history);
  applyScoreHistory(record, history);
}
