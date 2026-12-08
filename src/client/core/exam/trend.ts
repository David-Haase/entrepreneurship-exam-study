import type { ExamAttempt } from "../../../shared/exams.ts";
import type { ChartPoint, RecallTrend } from "../chart.ts";
import { localDay } from "../dates.ts";
import { chartViewTitles, plural } from "../labels.ts";
import { attemptStats, examDateLabel, examScoreLabel, type ExamScoring } from "./stats.ts";

const examTrendLength = 10;

function examPoint(attempt: ExamAttempt, number: number, scoring: ExamScoring): ChartPoint {
  const { total, correct } = attemptStats(attempt, scoring);
  const day = localDay(new Date(attempt.completedAt));
  return {
    key: attempt.id,
    stats: { day, attempts: total, correct, cards: 0, new: 0, recall: 0, retry: 0 },
    label: `${examDateLabel(attempt)} · ${attempt.label} · ${examScoreLabel(attempt, scoring)}`,
    display: { kind: "attempt", text: String(number) }
  };
}

/** Plots the scores of the latest completed exams from oldest to newest; `attempts` are newest first. */
export function buildExamTrend(completed: readonly ExamAttempt[], scoring: ExamScoring): RecallTrend {
  // An exam whose questions are all hidden in Settings has no score to plot.
  const attempts = completed.filter(attempt => attemptStats(attempt, scoring).total > 0);
  const shown = attempts.slice(0, examTrendLength).reverse();
  const first = attempts.length - shown.length + 1;
  const series = shown.map((attempt, index) => examPoint(attempt, first + index, scoring));
  const percents = attempts.reduce((sum, attempt) => sum + attemptStats(attempt, scoring).percent, 0);
  return {
    view: "exams",
    title: chartViewTitles.exams,
    isActivity: false,
    series,
    recentAttempts: series.reduce((sum, point) => sum + point.stats.attempts, 0),
    recentCorrect: series.reduce((sum, point) => sum + point.stats.correct, 0),
    scale: { max: 100, top: "100%", middle: "50%", zero: "0%" },
    totalLabel: {
      value: attempts.length ? `${String(Math.round(percents / attempts.length))}%` : "",
      detail: `average of ${String(attempts.length)} ${plural(attempts.length, "exam")}`
    },
    note: `Score per exam, up to your latest ${String(examTrendLength)}.`,
    ariaLabel: "Exam scores",
    emptyDetail: "Your exam scores appear here once you finish an exam."
  };
}
