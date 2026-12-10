import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRecallTrend, layoutChart, resolveSelectedKey, selectedDetailText } from "../../src/client/core/chart.ts";
import { buildExamTrend } from "../../src/client/core/exam/trend.ts";
import { selectProgressSummary } from "../../src/client/core/progress-view.ts";
import { defaultReviewSettings, mergeProgressRecords, normalizeProgressRecord } from "../../src/client/core/records.ts";
import { recordAttempt, studyTotals } from "../../src/client/core/scheduling.ts";
import type { ScoreHistory } from "../../src/client/core/score-history.ts";
import type { ProgressRecord } from "../../src/client/core/types.ts";
import { finishedExam, question } from "./fakes.ts";

const cards = [question("Q1"), question("Q2"), question("Q3")];
const today = "2026-12-01";
const at = (hour: number, minute: number) => new Date(2026, 11, 1, hour, minute).getTime();

function scored(entries: readonly (readonly [string, number, boolean])[]): ProgressRecord {
  const days: ScoreHistory["days"] = {};
  let correct = 0;
  for (const [day, time, hit] of entries) {
    (days[day] ??= []).push([time, hit]);
    if (hit) correct += 1;
  }
  return {
    recallAttempts: entries.length,
    recallCorrect: correct,
    scoreHistory: { days, carry: { attempts: 0, correct: 0 } }
  };
}

function scoreAnswer(existing: ProgressRecord | undefined, id: string, day: string, correct: boolean, retry = false) {
  return recordAttempt(existing, question("Q1"), {
    day,
    mode: "practice",
    now: new Date(`${day}T12:00:00`).getTime(),
    retry,
    nextAttemptId: () => id,
    plan: { day, reviewSettings: defaultReviewSettings, consolidationDay: null },
    hard: !correct,
    result: correct ? "correct" : "incorrect"
  });
}

test("overall and seven-day accuracy count the miss and the retry, then diverge when the miss ages out", () => {
  const miss = scoreAnswer(undefined, "a-1", "2026-11-25", false);
  const retry = scoreAnswer(miss, "a-2", "2026-11-25", true, true);
  const later = scoreAnswer(retry, "a-3", today, true);
  assert.ok(later);
  const records = { Q1: normalizeProgressRecord({ ...later }) };
  assert.equal(selectProgressSummary(cards, records, today).accuracyText, "67%");
  assert.equal(buildRecallTrend(cards, records, { day: today, preference: "week" }).totalLabel.detail, "2/3 correct");
  assert.equal(buildRecallTrend(cards, records, { day: today, preference: "today" }).totalLabel.detail, "1/1 correct");
  const next = "2026-12-02";
  assert.equal(selectProgressSummary(cards, records, next).accuracyText, "67%");
  assert.equal(buildRecallTrend(cards, records, { day: next, preference: "week" }).totalLabel.value, "100%");
});

test("sync keeps the newer review's score in either delivery order, even when the older review has more attempts", () => {
  const common = scoreAnswer(undefined, "a-1", "2026-11-29", false);
  const miss = scoreAnswer(common, "a-2", "2026-11-30", false);
  const older = scoreAnswer(miss, "a-3", "2026-11-30", true, true);
  const newer = scoreAnswer(common, "b-1", today, true);
  assert.ok(older && newer);

  for (const merged of [mergeProgressRecords(older, newer), mergeProgressRecords(newer, older)]) {
    const { correct, attempts } = studyTotals(cards, { Q1: merged }, today);
    assert.deepEqual({ correct, attempts }, { correct: 1, attempts: 2 });
    assert.deepEqual(merged.scoreHistory, newer.scoreHistory);
  }
});

test("the latest review carries one coherent score history and compaction retains lifetime scores", () => {
  const base = scoreAnswer(undefined, "a-1", "2026-11-25", false);
  const left = scoreAnswer(base, "a-2", "2026-11-25", true, true);
  const right = scoreAnswer(base, "b-1", "2026-11-25", false);
  assert.ok(left && right);
  let merged = mergeProgressRecords(left, right);
  assert.equal(merged.recallAttempts, 2);
  assert.equal(merged.recallCorrect, 1);
  assert.deepEqual(mergeProgressRecords(merged, right), merged);
  for (const day of ["2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", today, "2026-12-02"]) {
    const updated = scoreAnswer(merged, "a-daily", day, true);
    assert.ok(updated);
    merged = updated;
  }
  merged = mergeProgressRecords(merged, left);
  assert.equal(merged.recallAttempts, 9);
  assert.equal(merged.recallCorrect, 8);
  assert.deepEqual(merged.scoreHistory?.carry, { attempts: 2, correct: 1, through: "2026-11-25" });
  assert.equal(
    buildRecallTrend(cards, { Q1: merged }, { day: "2026-12-02", preference: "week" }).totalLabel.detail,
    "7/7 correct"
  );
});

test("earlier totals count when their full date range is in the week and show a gap when it straddles the boundary", () => {
  const old: ProgressRecord = {
    firstSeen: "2026-11-25",
    lastReviewed: "2026-11-30",
    recallAttempts: 3,
    recallCorrect: 2
  };
  const current = scoreAnswer(old, "a-1", today, false);
  assert.ok(current);
  const records = { Q1: current };
  const week = buildRecallTrend(cards, records, { day: today, preference: "week" });
  assert.equal(week.totalLabel.detail, "2/4 correct");
  assert.match(week.note, /exact time or day is unavailable/);
  const after = buildRecallTrend(cards, records, { day: "2026-12-02", preference: "week" });
  assert.equal(after.totalLabel.detail, "0/1 correct");
  assert.match(after.note, /older attempts lack dates/);
});

test("normalization derives lifetime counters from the same score history as the chart", () => {
  const record = normalizeProgressRecord({
    ...scored([[today, at(10, 0), true]]),
    recallAttempts: 2,
    recallCorrect: 0
  });
  const records = { Q1: record };
  assert.equal(selectProgressSummary(cards, records, today).accuracyText, "100%");
  assert.equal(buildRecallTrend(cards, records, { day: today, preference: "week" }).totalLabel.detail, "1/1 correct");
});

test("buildRecallTrend chooses today only when today is the sole day with attempts and honours preference", () => {
  const empty = buildRecallTrend(cards, {}, { day: today, preference: null });
  assert.equal(empty.view, "week");
  assert.equal(empty.series.length, 7);
  assert.equal(empty.recentAttempts, 0);
  assert.equal(selectedDetailText(empty, ""), "No scored attempts recorded for this period.");

  const todayOnlyRecords: Record<string, ProgressRecord> = {
    Q1: scored([[today, at(10, 0), true]]),
    Q2: scored([[today, at(10, 5), false]])
  };
  const autoToday = buildRecallTrend(cards, todayOnlyRecords, { day: today, preference: null });
  assert.equal(autoToday.view, "today");
  assert.deepEqual(
    autoToday.series.map(point => point.key),
    ["1", "2"]
  );
  assert.equal(autoToday.totalLabel.value, "50%");
  assert.equal(autoToday.totalLabel.detail, "1/2 correct");

  const forcedWeek = buildRecallTrend(cards, todayOnlyRecords, { day: today, preference: "week" });
  assert.equal(forcedWeek.view, "week");
  assert.equal(forcedWeek.series.length, 7);
  assert.equal(forcedWeek.series.at(-1)?.key, today);

  const multiDayRecords: Record<string, ProgressRecord> = {
    Q1: scored([
      ["2026-11-30", at(9, 0), true],
      [today, at(10, 0), false]
    ])
  };
  const autoWeek = buildRecallTrend(cards, multiDayRecords, { day: today, preference: null });
  assert.equal(autoWeek.view, "week");
  const forcedToday = buildRecallTrend(cards, multiDayRecords, { day: today, preference: "today" });
  assert.equal(forcedToday.view, "today");
  assert.equal(forcedToday.series.length, 1);
});

test("buildRecallTrend downsamples today attempts to at most 7 points including first and last in chronological order", () => {
  const manyCards = Array.from({ length: 20 }, (_, index) => question(`Q${String(index + 1)}`));
  const records: Record<string, ProgressRecord> = {};
  for (let index = 0; index < 20; index += 1) {
    // Store timestamps out of card order to prove chronological sorting before running totals.
    const order = 19 - index;
    records[`Q${String(index + 1)}`] = scored([[today, at(9, order), order % 2 === 0]]);
  }
  const trend = buildRecallTrend(manyCards, records, { day: today, preference: "today" });
  assert.equal(trend.series.length, 7);
  const first = trend.series[0];
  const last = trend.series.at(-1);
  assert.ok(first && last);
  assert.equal(first.key, "1");
  assert.equal(last.key, "20");
  assert.equal(first.stats.correct, 1);
  assert.equal(last.stats.correct, 10);
  assert.equal(trend.recentAttempts, 20);
  assert.equal(trend.recentCorrect, 10);
  assert.match(first.label, /^Attempt 1 at 09:00 · 100% · 1\/1 correct$/);

  const oneAttempt = buildRecallTrend(
    [question("Q1")],
    { Q1: scored([[today, at(10, 15), false]]) },
    { day: today, preference: "today" }
  );
  assert.deepEqual(
    oneAttempt.series.map(point => point.key),
    ["1"]
  );
  assert.equal(oneAttempt.series[0]?.stats.correct, 0);
});

test("buildRecallTrend aggregates 7-day activity counts, rounds scale to multiples of 4, and formats empty state", () => {
  const emptyActivity = buildRecallTrend(cards, {}, { day: today, preference: "activity" });
  assert.equal(emptyActivity.scale.max, 4);
  assert.deepEqual([emptyActivity.scale.top, emptyActivity.scale.middle, emptyActivity.scale.zero], ["4", "2", "0"]);
  assert.equal(selectedDetailText(emptyActivity, ""), "No study activity recorded yet.");

  const records: Record<string, ProgressRecord> = {
    Q1: {
      activityByDay: {
        "2026-11-24": { old: "new" },
        [today]: { a1: "new", a2: "retry", a3: "retry" }
      }
    },
    Q2: {
      activityByDay: {
        [today]: { b1: "recall", b2: "recall" }
      }
    }
  };
  const trend = buildRecallTrend(cards, records, { day: today, preference: "activity" });
  assert.equal(trend.recentAttempts, 5);
  assert.equal(trend.scale.max, 8);
  assert.deepEqual([trend.scale.top, trend.scale.middle, trend.scale.zero], ["8", "4", "0"]);
  assert.equal(trend.totalLabel.value, "5");
  assert.equal(trend.totalLabel.detail, "attempts");
  const last = trend.series.at(-1);
  assert.ok(last);
  assert.equal(last.stats.cards, 2);
  assert.equal(last.stats.new, 1);
  assert.equal(last.stats.recall, 2);
  assert.equal(last.stats.retry, 2);
  assert.equal(last.label, "1 Dec · 5 attempts across 2 cards · 1 new, 2 recall, 2 retry");
});

test("resolveSelectedKey keeps a valid selected day on the same view and falls back on view switch or missing data", () => {
  const records: Record<string, ProgressRecord> = {
    Q1: scored([
      ["2026-11-28", at(8, 0), true],
      [today, at(10, 0), false]
    ])
  };
  const week = buildRecallTrend(cards, records, { day: today, preference: "week" });
  assert.equal(resolveSelectedKey(week, "2026-11-28", "week"), "2026-11-28");
  assert.equal(resolveSelectedKey(week, "2026-11-25", "week"), today);
  assert.equal(resolveSelectedKey(week, "2026-11-28", "today"), today);
  assert.equal(selectedDetailText(week, "2026-11-25"), "25 Nov · No recorded attempts");
});

test("layoutChart connects the line across days without attempts, places guide on selected column, and stacks activity bars", () => {
  const records: Record<string, ProgressRecord> = {
    Q1: {
      ...scored([
        ["2026-11-25", at(8, 0), true],
        ["2026-11-26", at(8, 0), false],
        ["2026-11-29", at(8, 0), true],
        ["2026-11-30", at(8, 0), true],
        [today, at(8, 0), false]
      ]),
      activityByDay: {
        [today]: { a1: "new", a2: "recall", a3: "retry" }
      }
    }
  };
  const week = buildRecallTrend(cards, records, { day: today, preference: "week" });
  const lineLayout = layoutChart(week, "2026-11-29", { width: 700, height: 114 });
  assert.equal(lineLayout.kind, "line");
  assert.deepEqual(
    lineLayout.segments.map(segment => segment.map(point => point.key)),
    [["2026-11-25", "2026-11-26", "2026-11-29", "2026-11-30", today]]
  );
  assert.equal(lineLayout.guideX, 450);
  assert.equal(lineLayout.points.find(point => point.selected)?.key, "2026-11-29");

  const single = buildRecallTrend(
    cards,
    { Q1: scored([["2026-11-27", at(8, 0), true]]) },
    { day: today, preference: "week" }
  );
  const singleLayout = layoutChart(single, "", { width: 700, height: 114 });
  assert.equal(singleLayout.kind, "line");
  assert.equal(singleLayout.segments.length, 0);
  assert.equal(singleLayout.points.length, 1);
  assert.equal(singleLayout.guideX, null);

  const activity = buildRecallTrend(cards, records, { day: today, preference: "activity" });
  const barLayout = layoutChart(activity, today, { width: 700, height: 114 });
  assert.equal(barLayout.kind, "activity");
  const todayBar = barLayout.bars.at(-1);
  assert.ok(todayBar);
  const [newSlice, recallSlice, retrySlice] = todayBar.slices;
  assert.ok(newSlice && recallSlice && retrySlice);
  assert.equal(newSlice.y + newSlice.height, barLayout.baseline);
  assert.equal(recallSlice.y + recallSlice.height, newSlice.y);
  assert.equal(retrySlice.y + retrySlice.height, recallSlice.y);
});

test("the exam trend plots the latest 10 exams from oldest to newest, numbered and averaged within all exams", () => {
  const newestFirst = Array.from({ length: 12 }, (_, index) =>
    finishedExam(`exam-${String(12 - index)}`, { correct: 12 - index, total: 12 })
  );
  const trend = buildExamTrend(newestFirst, () => true);
  assert.deepEqual(
    trend.series.map(point => [point.display.kind === "attempt" && point.display.text, point.stats.correct]),
    Array.from({ length: 10 }, (_, index) => [String(index + 3), index + 3])
  );
  assert.equal(trend.totalLabel.value, "54%");
});
