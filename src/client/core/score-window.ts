import { isProgressQuestion } from "./bank.ts";
import { countScoredAttempts, scoreThrough, undatedScoreThrough, type Score } from "./score-history.ts";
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

function addTimed(window: ScoreWindow, today: string, day: string, attempts: readonly TimedAttempt[]): void {
  addDated(window, day, countScoredAttempts(attempts));
  if (day === today) window.timedToday.push(...attempts);
}

function addUndated(
  target: WindowScore,
  score: Score,
  from: string,
  through: string,
  first: string,
  last: string
): void {
  if ((through && through < first) || from > last) return;
  if (from >= first && from <= through && through <= last) addScore(target, score);
  else target.incomplete = true;
}

function addCompleteFirstTries(
  window: ScoreWindow,
  record: ReadonlyRecord,
  score: Score,
  first: string,
  today: string
): boolean {
  if (record.scoreHistory?.archivedThrough) return false;
  const saved = Object.entries(record.firstRecallByDay ?? {});
  const firstTries = countScoredAttempts(saved.map(([, result]) => result));
  if (firstTries.attempts !== score.attempts || firstTries.correct !== score.correct) return false;
  for (const [day, result] of saved) {
    if (day >= first && day <= today) addTimed(window, today, day, [result]);
  }
  return true;
}

function addOlderScore(window: ScoreWindow, record: ReadonlyRecord, first: string, today: string): void {
  const score = scoreThrough(record, "");
  if (!score.attempts || addCompleteFirstTries(window, record, score, first, today)) return;
  const firstSeen = record.firstSeen ?? "";
  const through = undatedScoreThrough(record);
  if (firstSeen && firstSeen === through && through >= first && through <= today) {
    addDated(window, through, score);
    return;
  }
  addUndated(window.week, score, firstSeen, through, first, today);
  addUndated(window.today, score, firstSeen, through, today, today);
}

function addRecord(window: ScoreWindow, record: ReadonlyRecord, first: string, today: string): void {
  for (const [day, attempts] of Object.entries(record.scoreHistory?.days ?? {})) {
    if (day >= first && day <= today) addTimed(window, today, day, Object.values(attempts));
  }
  addOlderScore(window, record, first, today);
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
