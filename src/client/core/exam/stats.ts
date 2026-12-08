import type { ExamAttempt, ExamAttemptItem } from "../../../shared/exams.ts";

export type ExamOutcome = "correct" | "wrong" | "unanswered";

export interface AttemptStats {
  readonly total: number;
  readonly correct: number;
  readonly wrong: number;
  readonly unanswered: number;
  readonly percent: number;
}

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit"
});

export function itemOutcome(item: ExamAttemptItem): ExamOutcome {
  if (item.correct) return "correct";
  return item.selected === null ? "unanswered" : "wrong";
}

export function attemptStats(attempt: ExamAttempt): AttemptStats {
  const outcomes = attempt.items.map(itemOutcome);
  const tally = (outcome: ExamOutcome) => outcomes.filter(entry => entry === outcome).length;
  const correct = tally("correct");
  return {
    total: outcomes.length,
    correct,
    wrong: tally("wrong"),
    unanswered: tally("unanswered"),
    percent: Math.round((correct / outcomes.length) * 100)
  };
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `${String(rest)}s`;
  return rest === 0 ? `${String(minutes)}m` : `${String(minutes)}m ${String(rest)}s`;
}

export function examDateLabel(attempt: ExamAttempt): string {
  return dateFormatter.format(new Date(attempt.completedAt));
}

export function examScoreLabel(attempt: ExamAttempt): string {
  const { correct, total, percent } = attemptStats(attempt);
  return `${String(correct)}/${String(total)} (${String(percent)}%)`;
}

/** Time used against the limit, e.g. "62m / 60m", and the overtime, e.g. "+2m", if any. */
export function examTime({ elapsedSec, durationSec }: ExamAttempt): {
  readonly used: string;
  readonly overtime: string | null;
} {
  return {
    used: `${formatDuration(elapsedSec)} / ${formatDuration(durationSec)}`,
    overtime: elapsedSec > durationSec ? `+${formatDuration(elapsedSec - durationSec)}` : null
  };
}

export function examTimeLabel(attempt: ExamAttempt): string {
  const { used, overtime } = examTime(attempt);
  return overtime ? `${used} (${overtime} overtime)` : used;
}

export interface ExamSummary {
  readonly taken: string;
  readonly average: string;
  readonly bestLatest: string;
  readonly pace: string;
}

/** Summarises completed exams, newest first; `pace` is the time used per question against the time allowed. */
export function examSummary(attempts: readonly ExamAttempt[]): ExamSummary | null {
  const latest = attempts[0];
  if (!latest) return null;
  const percents = attempts.map(attempt => attemptStats(attempt).percent);
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const questions = sum(attempts.map(({ items }) => items.length));
  const perQuestion = (seconds: number) => formatDuration(Math.round(seconds / questions));
  return {
    taken: String(attempts.length),
    average: `${String(Math.round(sum(percents) / attempts.length))}%`,
    bestLatest: `${String(Math.max(...percents))}% / ${String(attemptStats(latest).percent)}%`,
    pace: `${perQuestion(sum(attempts.map(({ elapsedSec }) => elapsedSec)))} / ${perQuestion(sum(attempts.map(({ durationSec }) => durationSec)))}`
  };
}
