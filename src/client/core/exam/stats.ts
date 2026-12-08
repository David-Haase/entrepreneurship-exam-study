import type { ExamAttempt, ExamAttemptItem } from "../../../shared/exams.ts";

export type ExamOutcome = "correct" | "wrong" | "unanswered" | "unscored";

/** Whether a question counts toward exam scores. Questions hidden in Settings do not. */
export type ExamScoring = (questionId: string) => boolean;
export const scoreEveryQuestion: ExamScoring = () => true;

export interface AttemptStats {
  readonly total: number;
  readonly correct: number;
  readonly wrong: number;
  readonly unanswered: number;
  readonly unscored: number;
  readonly percent: number;
}

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit"
});

export function itemOutcome(item: ExamAttemptItem, scoring: ExamScoring): ExamOutcome {
  if (!scoring(item.id)) return "unscored";
  if (item.correct) return "correct";
  return item.selected === null ? "unanswered" : "wrong";
}

export function attemptStats(attempt: ExamAttempt, scoring: ExamScoring): AttemptStats {
  const outcomes = attempt.items.map(item => itemOutcome(item, scoring));
  const tally = (outcome: ExamOutcome) => outcomes.filter(entry => entry === outcome).length;
  const correct = tally("correct");
  const unscored = tally("unscored");
  const total = outcomes.length - unscored;
  return {
    total,
    correct,
    wrong: tally("wrong"),
    unanswered: tally("unanswered"),
    unscored,
    percent: total ? Math.round((correct / total) * 100) : 0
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

export function examScoreLabel(attempt: ExamAttempt, scoring: ExamScoring): string {
  const { correct, total, percent } = attemptStats(attempt, scoring);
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
