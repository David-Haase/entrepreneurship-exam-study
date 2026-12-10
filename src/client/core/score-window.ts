import { isProgressQuestion } from "./bank.ts";
import { carriedScore, scoreForAttempts, type Score } from "./score-history.ts";
import type { Question, ReadonlyRecord, ReadonlyRecords } from "./types.ts";

type TimedAttempt = readonly [number, boolean];

export interface WindowScore extends Score {
  incomplete: boolean;
}

interface ScoreWindow {
  readonly byDay: Map<string, Score>;
  readonly timedToday: TimedAttempt[];
  readonly week: WindowScore;
  readonly today: WindowScore;
}

function addScore(target: Score, source: Score): void {
  target.attempts += source.attempts;
  target.correct += source.correct;
}

function addDated(window: ScoreWindow, day: string, score: Score): void {
  const total = window.byDay.get(day) ?? { attempts: 0, correct: 0 };
  addScore(total, score);
  window.byDay.set(day, total);
}

function fitsInWindow(from: string, through: string | undefined, first: string, today: string): boolean {
  return through !== undefined && from >= first && from <= through && through <= today;
}

function addCarry(window: ScoreWindow, record: ReadonlyRecord, first: string, today: string): void {
  const carry = carriedScore(record);
  const from = record.firstSeen ?? "";
  const through = carry.through ?? today;
  if (!carry.attempts || through < first || from > today) return;
  if (!fitsInWindow(from, carry.through, first, today)) {
    window.week.incomplete = true;
  } else if (from === through) {
    addDated(window, from, carry);
    return;
  } else {
    addScore(window.week, carry);
  }
  if (through >= today) window.today.incomplete = true;
}

function addRecord(window: ScoreWindow, record: ReadonlyRecord, first: string, today: string): void {
  for (const [day, attempts] of Object.entries(record.scoreHistory?.days ?? {})) {
    if (day < first || day > today) continue;
    addDated(window, day, scoreForAttempts(attempts));
    if (day === today) window.timedToday.push(...attempts);
  }
  addCarry(window, record, first, today);
}

export function selectScoreWindow(
  cards: readonly Question[],
  records: ReadonlyRecords,
  first: string,
  today: string
): ScoreWindow {
  const window: ScoreWindow = {
    byDay: new Map(),
    timedToday: [],
    week: { attempts: 0, correct: 0, incomplete: false },
    today: { attempts: 0, correct: 0, incomplete: false }
  };
  for (const card of cards) {
    const record = records[card.id];
    if (record && isProgressQuestion(card)) addRecord(window, record, first, today);
  }
  for (const [day, score] of window.byDay) {
    addScore(window.week, score);
    if (day === today) addScore(window.today, score);
  }
  return window;
}
