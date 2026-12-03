import { isProgressQuestion, isUnscored, questionFormat } from "./bank.ts";
import { calendarDate, localDay } from "./dates.ts";
import { intervals, mergeFirstRecalls, mergeStudyActivity, nextStamp } from "./records.ts";
import type { DeepReadonly, Mode, ProgressRecord, Question, ReviewResult, ReviewSettings } from "./types.ts";

export const establishedRecallDays = 2;

export type ProgressStatus = "new" | "learning" | "due" | "recalled" | "parked" | "ungraded";

export interface SchedulePlan {
  readonly day: string;
  readonly reviewSettings: ReviewSettings;
  readonly consolidationDay: string | null;
}

export interface SeenAttemptOptions {
  readonly day: string;
  readonly mode: Mode;
  readonly now: number;
  readonly retry: boolean;
  readonly nextAttemptId: () => string;
}

export interface RecordAttemptOptions extends SeenAttemptOptions {
  readonly plan: SchedulePlan;
  readonly hard: boolean;
  readonly result: ReviewResult;
}

export interface StudyTotals {
  readonly total: number;
  readonly seen: number;
  readonly done: number;
  readonly due: number;
  readonly parked: number;
  readonly attempts: number;
  readonly correct: number;
  readonly repeated: number;
  readonly recalled: number;
}

type ReadonlyRecord = DeepReadonly<ProgressRecord>;
type ReadonlyRecords = Readonly<Record<string, ReadonlyRecord | undefined>>;

export function reviewRequested(record: ReadonlyRecord | undefined): boolean {
  return (record?.reviewRequestedAt || 0) > (record?.syncReviewedAt || 0);
}

export function isDue(record: ReadonlyRecord | undefined, day: string): boolean {
  return reviewRequested(record) || Boolean(record?.due && record.due <= day && record.lastReviewed !== day);
}

export function isUnseen(record: ReadonlyRecord | undefined): boolean {
  return !record?.firstSeen;
}

export function eligible(record: ReadonlyRecord | undefined, mode: Mode): boolean {
  const parked = Boolean(record?.parked);
  return mode === "parked" ? parked : !parked;
}

export function readyForStudy(record: ReadonlyRecord | undefined, day: string): boolean {
  return eligible(record, "practice") && (isDue(record, day) || isUnseen(record));
}

export function recordedPractices(record: ReadonlyRecord): number {
  const recent = Object.values(record.activityByDay ?? {}).reduce(
    (total, events) => total + Object.keys(events).length,
    0
  );
  return Math.max(record.practiceCount || 0, record.recallAttempts || 0, recent, Number(Boolean(record.firstSeen)));
}

export function dueDateFor(day: string, days: number, recallStreak: number, consolidationDay: string | null): string {
  const candidate = localDay(calendarDate(day, days));
  if (
    recallStreak < establishedRecallDays &&
    consolidationDay !== null &&
    day < consolidationDay &&
    candidate > consolidationDay
  ) {
    return consolidationDay;
  }
  return candidate;
}

export function nextSchedule(record: ProgressRecord, hard: boolean, plan: SchedulePlan): ProgressRecord {
  const next: ProgressRecord = { ...record };
  const alreadyReviewedToday = record.lastReviewed === plan.day;
  if (hard) {
    const tomorrow = dueDateFor(plan.day, 1, 0, plan.consolidationDay);
    next.recallStreak = 0;
    next.stage = 0;
    if (!alreadyReviewedToday || !next.due || tomorrow < next.due) next.due = tomorrow;
  } else if (!alreadyReviewedToday) {
    const streak = (record.recallStreak || 0) + 1;
    next.recallStreak = streak;
    const intervalIndex = Math.min(streak - 1, intervals.length - 1);
    next.stage = Math.min(streak, intervals.length - 1);
    const { mode, days } = plan.reviewSettings;
    const stepDays = intervals[intervalIndex] ?? days;
    next.due =
      mode === "fixed"
        ? localDay(calendarDate(plan.day, days))
        : dueDateFor(plan.day, Math.min(stepDays, days), streak, plan.consolidationDay);
  }
  next.lastReviewed = plan.day;
  return next;
}

export function markAttemptSeen(existing: ProgressRecord | undefined, options: SeenAttemptOptions): ProgressRecord {
  const next: ProgressRecord = existing ? structuredClone(existing) : {};
  next.practiceCount = recordedPractices(next) + 1;
  if (options.mode === "practice") {
    const type = options.retry ? "retry" : next.firstSeen ? "recall" : "new";
    const id = options.nextAttemptId();
    next.activityByDay = mergeStudyActivity(next.activityByDay, { [options.day]: { [id]: type } });
  }
  if (!next.firstSeen) {
    next.firstSeen = options.day;
    next.firstSeenDay = options.day;
  }
  if (next.lastResult === "incorrect") next.everIncorrect = true;
  next.syncReviewedAt = nextStamp(options.now, next.syncReviewedAt || 0, next.reviewRequestedAt || 0);
  return next;
}

export function recordAttempt(
  existing: ProgressRecord | undefined,
  question: Question,
  options: RecordAttemptOptions
): ProgressRecord | undefined {
  if (!isProgressQuestion(question)) return existing;
  const seen = markAttemptSeen(existing, options);
  seen.recallAttempts = (seen.recallAttempts || 0) + 1;
  if (options.result === "correct" || options.result === "self-assessed") {
    seen.recallCorrect = (seen.recallCorrect || 0) + 1;
  }
  if (options.result === "incorrect") seen.everIncorrect = true;
  if (questionFormat(question).kind === "choice" && !seen.firstRecallByDay?.[options.plan.day]) {
    seen.firstRecallByDay = mergeFirstRecalls(seen.firstRecallByDay, {
      [options.plan.day]: [seen.syncReviewedAt, options.result === "correct"]
    });
  }
  const scheduled = nextSchedule(seen, options.hard, options.plan);
  scheduled.lastResult = options.result;
  return scheduled;
}

export function tomorrowReviews(questions: readonly Question[], records: ReadonlyRecords, day: string): Question[] {
  const tomorrow = localDay(calendarDate(day, 1));
  const todayStartedAt = calendarDate(day).getTime();
  return questions.filter(question => {
    const record = records[question.id];
    return (
      record?.due === tomorrow &&
      eligible(record, "practice") &&
      !reviewRequested(record) &&
      (record.reviewRequestedAt || 0) < todayStartedAt
    );
  });
}

export function progressStatus(question: Question, record: ReadonlyRecord | undefined, day: string): ProgressStatus {
  if (record?.parked) return "parked";
  if (isUnseen(record)) return "new";
  if (isDue(record, day)) return "due";
  if (isUnscored(question)) return "ungraded";
  return (record?.recallStreak || 0) >= establishedRecallDays ? "recalled" : "learning";
}

function isDone(record: ReadonlyRecord | undefined): boolean {
  return Boolean(record?.parked) || record?.lastResult === "correct" || record?.lastResult === "self-assessed";
}

function addRecallTotals(
  totals: { attempts: number; correct: number; repeated: number; recalled: number },
  record: ReadonlyRecord
): void {
  const attempts = record.recallAttempts || 0;
  totals.attempts += attempts;
  totals.correct += record.recallCorrect || 0;
  if (attempts >= 2) totals.repeated += 1;
  if ((record.recallStreak || 0) >= establishedRecallDays) totals.recalled += 1;
}

export function studyTotals(questions: readonly Question[], records: ReadonlyRecords, day: string): StudyTotals {
  const totals = {
    total: questions.length,
    seen: 0,
    done: 0,
    due: 0,
    parked: 0,
    attempts: 0,
    correct: 0,
    repeated: 0,
    recalled: 0
  };
  for (const question of questions) {
    const record = records[question.id];
    if (!record) continue;
    if (record.firstSeen) totals.seen += 1;
    if (isDone(record)) totals.done += 1;
    if (record.parked) totals.parked += 1;
    else if (isDue(record, day)) totals.due += 1;
    if (isProgressQuestion(question)) addRecallTotals(totals, record);
  }
  return totals;
}
