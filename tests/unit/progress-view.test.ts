import assert from "node:assert/strict";
import { test } from "node:test";
import { createBankIndex, noVariants } from "../../src/client/core/bank.ts";
import { reviewIntervalSummary, type CourseLabels } from "../../src/client/core/labels.ts";
import { selectParked } from "../../src/client/core/parked-view.ts";
import {
  computeStatusRing,
  selectHistory,
  selectLectureBreakdown,
  selectProgressSummary
} from "../../src/client/core/progress-view.ts";
import { defaultReviewSettings } from "../../src/client/core/records.ts";
import type { Bank, ProgressRecord, StudyState } from "../../src/client/core/types.ts";
import { applyViewAction } from "../../src/client/core/view-actions.ts";
import { restoreTabView } from "../../src/client/core/view-state.ts";
import { question, sampleCourseLabels } from "./fakes.ts";

const course: CourseLabels = {
  ...sampleCourseLabels,
  lectureNames: { "0": "Historical material", "1": "Introduction", "2": "Business Models" }
};
const day = "2026-12-01";

const sampleQuestions = [
  question("Q1", {
    lecture: 1,
    page: 5,
    kind: "generated",
    stem: "What defines a scalable startup?",
    concept: "Scalability"
  }),
  question("Q2", {
    lecture: 2,
    page: 10,
    kind: "original",
    paper: "S24",
    number: 3,
    examPage: 2,
    stem: "Which canvas block captures revenue?",
    concept: "Business Model Canvas"
  }),
  question("Q3", {
    lecture: 0,
    page: 1,
    kind: "lecture",
    options: [],
    answer: null,
    selfAssess: true,
    stem: "Reflect on founder motivation.",
    concept: "Founders"
  }),
  question("Q4", {
    lecture: 2,
    page: 4,
    kind: "generated",
    ungraded: true,
    stem: "Explore an ungraded case prompt.",
    concept: "Case"
  })
];

const sampleBank: Bank = { schemaVersion: 1, id: "progress-bank", questions: sampleQuestions };

test("selectHistory counts statuses, filters by status/wrongOnly/query, and formats empty states", () => {
  const empty = selectHistory(
    sampleQuestions,
    {},
    { day, course, filter: { status: "seen", query: "", wrongOnly: false, sort: "recent" } }
  );
  assert.equal(empty.counts.seen, 0);
  assert.equal(empty.counts.new, 4);
  assert.equal(empty.countText, "Questions you work through will appear here.");

  const baseTime = Date.parse("2026-12-01T10:00:00Z");
  const records: Record<string, ProgressRecord> = {
    Q1: {
      firstSeen: day,
      lastReviewed: day,
      due: "2026-12-03",
      syncReviewedAt: baseTime + 200,
      recallAttempts: 2,
      recallCorrect: 1,
      recallStreak: 1,
      lastResult: "correct",
      everIncorrect: true
    },
    Q2: {
      firstSeen: "2026-11-29",
      lastReviewed: "2026-11-29",
      due: "2026-12-01",
      syncReviewedAt: baseTime + 100,
      recallAttempts: 3,
      recallCorrect: 3,
      recallStreak: 2,
      lastResult: "correct"
    },
    Q3: { firstSeen: day, parked: true, syncParkedAt: baseTime + 300 },
    Q4: { firstSeen: day, syncReviewedAt: baseTime + 150 }
  };
  const seen = selectHistory(sampleQuestions, records, {
    day,
    course,
    filter: { status: "seen", query: "", wrongOnly: false, sort: "recent" }
  });
  assert.deepEqual(seen.counts, { seen: 4, all: 4, new: 0, learning: 1, due: 1, recalled: 0, parked: 1, ungraded: 1 });
  assert.equal(seen.countText, "4 questions");
  assert.deepEqual(
    seen.rows.map(row => row.id),
    ["Q1", "Q4", "Q2", "Q3"]
  );

  const wrongOnly = selectHistory(sampleQuestions, records, {
    day,
    course,
    filter: { status: "seen", query: "", wrongOnly: true, sort: "recent" }
  });
  assert.deepEqual(
    wrongOnly.rows.map(row => row.id),
    ["Q1"]
  );

  const searchOrigin = selectHistory(sampleQuestions, records, {
    day,
    course,
    filter: { status: "all", query: "summer 2024", wrongOnly: false, sort: "recent" }
  });
  assert.deepEqual(
    searchOrigin.rows.map(row => row.id),
    ["Q2"]
  );

  const noMatch = selectHistory(sampleQuestions, records, {
    day,
    course,
    filter: { status: "recalled", query: "", wrongOnly: false, sort: "recent" }
  });
  assert.equal(noMatch.countText, "No questions match these filters.");
});

test("selectHistory sorts by accuracy, due date, attempts and lecture with recency tie-breakers", () => {
  const records: Record<string, ProgressRecord> = {
    Q1: {
      firstSeen: day,
      due: "2026-12-03",
      syncReviewedAt: 100,
      recallAttempts: 2,
      recallCorrect: 2,
      lastResult: "correct"
    },
    Q2: {
      firstSeen: day,
      due: "2026-12-02",
      syncReviewedAt: 300,
      recallAttempts: 2,
      recallCorrect: 1,
      lastResult: "incorrect"
    },
    Q3: {
      firstSeen: day,
      due: "2026-12-03",
      syncReviewedAt: 200,
      recallAttempts: 2,
      recallCorrect: 2,
      lastResult: "self-assessed"
    }
  };
  const byAccuracy = selectHistory(sampleQuestions, records, {
    day,
    course,
    filter: { status: "seen", query: "", wrongOnly: false, sort: "accuracy" }
  });
  assert.deepEqual(
    byAccuracy.rows.map(row => row.id),
    ["Q2", "Q3", "Q1"]
  );
  assert.equal(byAccuracy.rows[0]?.detailText, "1/2 correct");

  const byDue = selectHistory(sampleQuestions, records, {
    day,
    course,
    filter: { status: "seen", query: "", wrongOnly: false, sort: "due" }
  });
  assert.deepEqual(
    byDue.rows.map(row => row.id),
    ["Q2", "Q3", "Q1"]
  );
  const firstDue = byDue.rows[0];
  assert.ok(firstDue);
  assert.equal(firstDue.detailText, "2 Dec");
  assert.equal(firstDue.detailTitle, "Next review");

  const byLecture = selectHistory(sampleQuestions, records, {
    day,
    course,
    filter: { status: "seen", query: "", wrongOnly: false, sort: "lecture" }
  });
  assert.deepEqual(
    byLecture.rows.map(row => row.id),
    ["Q1", "Q2", "Q3"]
  );
  assert.equal(byLecture.rows[0]?.detailText, "Lecture 1");
});

test("computeStatusRing, selectProgressSummary and selectLectureBreakdown format dashboard metrics", () => {
  const emptyRing = computeStatusRing({
    seen: 0,
    all: 0,
    new: 0,
    learning: 0,
    due: 0,
    recalled: 0,
    parked: 0,
    ungraded: 0
  });
  assert.equal(emptyRing.seenPercent, "—");
  assert.deepEqual(emptyRing.segments, []);

  const ring = computeStatusRing({ seen: 3, all: 4, new: 1, learning: 1, due: 0, recalled: 2, parked: 0, ungraded: 0 });
  assert.equal(ring.seenPercent, "75%");
  assert.deepEqual(ring.segments, [
    { status: "new", start: 0, end: 25 },
    { status: "learning", start: 25, end: 50 },
    { status: "recalled", start: 50, end: 100 }
  ]);

  const records: Record<string, ProgressRecord> = {
    Q1: { firstSeen: day, recallAttempts: 2, recallCorrect: 2, recallStreak: 2 },
    Q2: { firstSeen: day, due: "2026-12-01", recallAttempts: 1, recallCorrect: 0 }
  };
  const summary = selectProgressSummary(sampleQuestions, records, day);
  assert.equal(summary.seenText, "2 / 4");
  assert.equal(summary.accuracyText, "67%");
  assert.equal(summary.accuracyTitle, "2 of 3 scored attempts correct");
  assert.equal(summary.repeated, "1");
  assert.equal(summary.recalled, "1");

  const lectures = selectLectureBreakdown(sampleQuestions, records, { day, course });
  assert.deepEqual(
    lectures.map(row => row.title),
    ["Introduction", "Business Models", "Historical material"]
  );
  assert.equal(selectLectureBreakdown(sampleQuestions.slice(0, 1), records, { day, course }).length, 0);
});

test("selectParked supports multi-term search, origin filtering, sort orders and tie-breakers", () => {
  const bank = createBankIndex(
    { bank: sampleBank, custom: false, variants: noVariants },
    { bankId: sampleBank.id, examDate: null }
  );
  const records: Record<string, ProgressRecord> = {
    Q1: { parked: true, syncParkedAt: 100, recallAttempts: 2 },
    Q2: { parked: true, syncParkedAt: 300, recallAttempts: 2 },
    Q3: { parked: true, syncParkedAt: 200, recallAttempts: 5 }
  };
  const all = selectParked(bank, records, { course, filter: { query: "", origin: "all", sort: "recent" } });
  assert.equal(all.total, 3);
  assert.equal(all.summaryText, "3 parked questions");
  assert.deepEqual(
    all.rows.map(row => row.id),
    ["Q2", "Q3", "Q1"]
  );

  const multiTerm = selectParked(bank, records, {
    course,
    filter: { query: "historical written", origin: "all", sort: "recent" }
  });
  assert.deepEqual(
    multiTerm.rows.map(row => row.id),
    ["Q3"]
  );
  assert.equal(multiTerm.summaryText, "1 of 3 parked questions");

  const byAttempts = selectParked(bank, records, { course, filter: { query: "", origin: "all", sort: "attempts" } });
  assert.deepEqual(
    byAttempts.rows.map(row => row.id),
    ["Q3", "Q2", "Q1"]
  );

  const byOrigin = selectParked(bank, records, { course, filter: { query: "", origin: "original", sort: "oldest" } });
  assert.deepEqual(
    byOrigin.rows.map(row => row.id),
    ["Q2"]
  );

  const hiddenInSettings = selectParked(
    bank,
    { ...records, HIDDEN: { parked: true } },
    { course, filter: { query: "", origin: "all", sort: "recent" } }
  );
  assert.equal(hiddenInSettings.summaryText, "3 parked questions · 1 more hidden in Settings");

  const empty = selectParked(bank, {}, { course, filter: { query: "", origin: "all", sort: "recent" } });
  assert.equal(empty.summaryText, "Park a question in Study to find it here.");
});

test("reviewIntervalSummary and view actions update sorts, parked session, and history queueing", () => {
  assert.equal(reviewIntervalSummary("growing", 21, true), "2 → 4 → 7 → 14 → 21 days");
  assert.equal(reviewIntervalSummary("growing", 5, true), "2 → 4 → 5 days");
  assert.equal(reviewIntervalSummary("fixed", 1, true), "Repeat every 1 day after a successful review.");
  assert.equal(reviewIntervalSummary("fixed", 0, false), "Enter a whole number within the allowed range.");

  const bank = createBankIndex(
    { bank: sampleBank, custom: false, variants: noVariants },
    { bankId: sampleBank.id, examDate: null }
  );
  const records: Record<string, ProgressRecord> = {
    Q1: { firstSeen: day, parked: true, syncParkedAt: 100, syncReviewedAt: 50 },
    Q2: { firstSeen: day, parked: true, syncParkedAt: 200, syncReviewedAt: 50 }
  };
  const study: StudyState = {
    ...restoreTabView(null, bank),
    day,
    mode: "parked",
    records,
    reviewSettings: defaultReviewSettings
  };
  const context = { bank, course, now: () => 500, random: () => 0 };

  assert.equal(applyViewAction(study, context, { type: "set-parked-sort", sort: "oldest" }).kind, "view-saved");
  assert.equal(study.parkedSort, "oldest");
  const opened = applyViewAction(study, context, {
    type: "open-parked",
    questionId: "Q1",
    filter: { query: "", origin: "all", sort: "oldest" }
  });
  assert.deepEqual(opened, { kind: "changed", focus: "question-title", sync: false });
  assert.deepEqual(
    study.sessions["parked"]?.items.map(item => item.id),
    ["Q1", "Q2"]
  );

  const closed = applyViewAction(study, context, { type: "close-parked" });
  assert.deepEqual(closed, { kind: "changed", sync: false, closeParked: { focusId: "Q1" } });
  assert.equal(study.sessions["parked"], undefined);

  study.mode = "history";
  const queued = applyViewAction(study, context, { type: "queue-history", questionId: "Q1" });
  assert.deepEqual(queued, { kind: "changed", announce: "Question added to Study.", sync: true });
  const updated = study.records["Q1"];
  assert.ok(updated);
  assert.equal(updated.parked, false);
  assert.equal(updated.reviewRequestedAt, 500);
  assert.equal(applyViewAction(study, context, { type: "queue-history", questionId: "Q1" }).kind, "ignored");
});
