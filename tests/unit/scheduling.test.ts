import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultReviewSettings } from "../../src/client/core/records.ts";
import {
  isDue,
  nextSchedule,
  progressStatus,
  recordAttempt,
  studyTotals,
  tomorrowReviews,
  type SchedulePlan
} from "../../src/client/core/scheduling.ts";
import type { ProgressRecord } from "../../src/client/core/types.ts";
import { question } from "./fakes.ts";

const growingPlan = (day: string, days = 21, consolidationDay: string | null = null): SchedulePlan => ({
  day,
  reviewSettings: { ...defaultReviewSettings, mode: "growing", days },
  consolidationDay
});

const fixedPlan = (day: string, days: number, consolidationDay: string | null = null): SchedulePlan => ({
  day,
  reviewSettings: { ...defaultReviewSettings, mode: "fixed", days },
  consolidationDay
});

test("growing schedule advances through 2, 4, 7, 14, 21 days capped by settings, while fixed repeats days", () => {
  let record: ProgressRecord = {};
  const expectedDays = ["2026-12-03", "2026-12-07", "2026-12-14", "2026-12-28", "2027-01-18"];
  for (const expected of expectedDays) {
    record = nextSchedule(record, false, growingPlan(record.due ?? "2026-12-01"));
    assert.equal(record.due, expected);
  }
  const capped = nextSchedule({ recallStreak: 3, lastReviewed: "2026-11-20" }, false, growingPlan("2026-12-01", 5));
  assert.equal(capped.due, "2026-12-06");
  const fixed = nextSchedule({ recallStreak: 0 }, false, fixedPlan("2026-12-01", 6, "2026-12-10"));
  assert.equal(fixed.due, "2026-12-07");
});

test("hard resets streak to 0, schedules tomorrow without pushing an earlier same-day due later, and repeat successes stay put", () => {
  const original: ProgressRecord = { recallStreak: 3, stage: 3, lastReviewed: "2026-12-01", due: "2026-12-08" };
  const snapshot = structuredClone(original);
  const repeatSuccess = nextSchedule(original, false, growingPlan("2026-12-01"));
  assert.deepEqual(original, snapshot);
  assert.equal(repeatSuccess.recallStreak, 3);
  assert.equal(repeatSuccess.due, "2026-12-08");

  const reviewedAgain = nextSchedule(original, true, growingPlan("2026-12-01"));
  assert.equal(reviewedAgain.recallStreak, 0);
  assert.equal(reviewedAgain.stage, 0);
  assert.equal(reviewedAgain.due, "2026-12-02");

  const alreadyDueToday: ProgressRecord = { recallStreak: 1, lastReviewed: "2026-12-01", due: "2026-12-01" };
  const missedSameDay = nextSchedule(alreadyDueToday, true, growingPlan("2026-12-01"));
  assert.equal(missedSameDay.due, "2026-12-01");
});

test("consolidation cap clamps low-streak cards before the exam eve, leaves established streaks and exam eve uncapped", () => {
  const consolidation = "2026-12-10";
  const newCard = nextSchedule({}, false, growingPlan("2026-12-09", 21, consolidation));
  assert.equal(newCard.due, "2026-12-10");

  const established = nextSchedule(
    { recallStreak: 1, lastReviewed: "2026-12-01" },
    false,
    growingPlan("2026-12-09", 21, consolidation)
  );
  assert.equal(established.recallStreak, 2);
  assert.equal(established.due, "2026-12-13");

  const onExamEve = nextSchedule({}, false, growingPlan("2026-12-10", 21, consolidation));
  assert.equal(onExamEve.due, "2026-12-12");
});

test("isDue honours requested reviews over same-day lastReviewed, and tomorrowReviews filters eligible next-day cards", () => {
  const requestedSameDay: ProgressRecord = {
    lastReviewed: "2026-12-01",
    due: "2026-12-05",
    syncReviewedAt: 100,
    reviewRequestedAt: 200
  };
  assert.equal(isDue(requestedSameDay, "2026-12-01"), true);
  assert.equal(isDue({ lastReviewed: "2026-12-01", due: "2026-12-01" }, "2026-12-01"), false);
  assert.equal(isDue({ lastReviewed: "2026-11-30", due: "2026-12-01" }, "2026-12-01"), true);

  const cards = [question("Q1"), question("Q2"), question("Q3"), question("Q4")];
  const todayStart = new Date(2026, 11, 1).getTime();
  const records: Record<string, ProgressRecord> = {
    Q1: { due: "2026-12-02", firstSeen: "2026-12-01", syncReviewedAt: todayStart + 10 },
    Q2: { due: "2026-12-02", parked: true },
    Q3: { due: "2026-12-02", syncReviewedAt: todayStart + 50, reviewRequestedAt: todayStart + 10 },
    Q4: { due: "2026-12-03" }
  };
  assert.deepEqual(
    tomorrowReviews(cards, records, "2026-12-01").map(item => item.id),
    ["Q1"]
  );
});

test("recordAttempt updates recall metrics without mutating inputs, and studyTotals summarizes progress and statuses", () => {
  const graded = question("Q1");
  const free = question("Q2", { kind: "lecture", options: [], answer: null, selfAssess: true });
  const ungraded = question("Q3", { ungraded: true, answer: null });
  const prior: ProgressRecord = { firstSeen: "2026-11-30", recallStreak: 1, recallAttempts: 1, recallCorrect: 1 };
  const updated = recordAttempt(prior, graded, {
    day: "2026-12-01",
    mode: "practice",
    now: 500,
    retry: false,
    nextAttemptId: () => "w-1",
    plan: growingPlan("2026-12-01"),
    hard: false,
    result: "correct"
  });
  assert.equal(prior.recallAttempts, 1);
  assert.ok(updated);
  assert.equal(updated.recallAttempts, 2);
  assert.equal(updated.recallCorrect, 2);
  assert.equal(updated.recallStreak, 2);
  assert.deepEqual(updated.firstRecallByDay?.["2026-12-01"], [500, true]);
  assert.deepEqual(updated.activityByDay?.["2026-12-01"], { "w-1": "recall" });
  assert.equal(
    recordAttempt(undefined, ungraded, {
      day: "2026-12-01",
      mode: "practice",
      now: 600,
      retry: false,
      nextAttemptId: () => "w-2",
      plan: growingPlan("2026-12-01"),
      hard: false,
      result: "correct"
    }),
    undefined
  );

  const records: Record<string, ProgressRecord> = {
    Q1: updated,
    Q2: { firstSeen: "2026-12-01", parked: true, lastResult: "self-assessed", recallAttempts: 1, recallCorrect: 1 },
    Q3: { firstSeen: "2026-12-01" }
  };
  assert.equal(progressStatus(graded, records["Q1"], "2026-12-01"), "recalled");
  assert.equal(progressStatus(free, records["Q2"], "2026-12-01"), "parked");
  assert.equal(progressStatus(ungraded, records["Q3"], "2026-12-01"), "ungraded");
  assert.deepEqual(studyTotals([graded, free, ungraded], records, "2026-12-01"), {
    total: 3,
    seen: 3,
    done: 2,
    due: 0,
    parked: 1,
    attempts: 3,
    correct: 3,
    repeated: 1,
    recalled: 1
  });
});
