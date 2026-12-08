import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRecallTrend, layoutChart, resolveSelectedKey, selectedDetailText } from "../../src/client/core/chart.ts";
import { buildExamTrend } from "../../src/client/core/exam/trend.ts";
import type { ProgressRecord } from "../../src/client/core/types.ts";
import { finishedExam, question } from "./fakes.ts";

const cards = [question("Q1"), question("Q2"), question("Q3")];
const today = "2026-12-01";
const at = (hour: number, minute: number) => new Date(2026, 11, 1, hour, minute).getTime();

test("buildRecallTrend chooses today only when today is the sole day with attempts and honours preference", () => {
  const empty = buildRecallTrend(cards, {}, { day: today, preference: null });
  assert.equal(empty.view, "week");
  assert.equal(empty.series.length, 7);
  assert.equal(empty.recentAttempts, 0);
  assert.equal(selectedDetailText(empty, ""), "The timeline starts with your first unassisted multiple-choice answer.");

  const todayOnlyRecords: Record<string, ProgressRecord> = {
    Q1: { firstRecallByDay: { [today]: [at(10, 0), true] } },
    Q2: { firstRecallByDay: { [today]: [at(10, 5), false] } }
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
    Q1: { firstRecallByDay: { "2026-11-30": [at(9, 0), true], [today]: [at(10, 0), false] } }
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
    records[`Q${String(index + 1)}`] = {
      firstRecallByDay: { [today]: [at(9, order), order % 2 === 0] }
    };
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
    { Q1: { firstRecallByDay: { [today]: [at(10, 15), false] } } },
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
    Q1: { firstRecallByDay: { "2026-11-28": [at(8, 0), true], [today]: [at(10, 0), false] } }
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
      firstRecallByDay: {
        "2026-11-25": [at(8, 0), true],
        "2026-11-26": [at(8, 0), false],
        "2026-11-29": [at(8, 0), true],
        "2026-11-30": [at(8, 0), true],
        [today]: [at(8, 0), false]
      },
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
    { Q1: { firstRecallByDay: { "2026-11-27": [at(8, 0), true] } } },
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
