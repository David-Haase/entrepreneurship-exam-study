import assert from "node:assert/strict";
import { test } from "node:test";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { defaultReviewSettings, defaultSamplingPreferences } from "../../src/client/core/records.ts";
import { applyStudyAction, type StudyActionContext } from "../../src/client/core/study-actions.ts";
import type { Question, StudyState } from "../../src/client/core/types.ts";
import { applyViewAction } from "../../src/client/core/view-actions.ts";
import { createTabView } from "../../src/client/core/view-state.ts";
import { indexOf, question, sampleCourseLabels } from "./fakes.ts";

const sampleCourse: CourseLabels = sampleCourseLabels;

function setup(questions: Question[], studyOverrides: Partial<StudyState> = {}) {
  const bank = indexOf({ schemaVersion: 1, id: "act-bank", questions });
  let seq = 0;
  const context: StudyActionContext = {
    bank,
    sampling: defaultSamplingPreferences(),
    questionOrder: "slide",
    course: sampleCourse,
    env: {
      now: () => 5000,
      preciseNow: () => 5000.5,
      random: () => 0.1,
      writerId: "w1",
      nextAttemptId: () => `w1-${String(++seq)}`
    }
  };
  const study: StudyState = {
    ...createTabView(),
    day: "2026-12-01",
    records: {},
    reviewSettings: defaultReviewSettings,
    ...studyOverrides
  };
  return { bank, context, study };
}

test("answering correctly, reviewing again, and continuing advance progress and announce retry vs tomorrow", () => {
  const many = Array.from({ length: 14 }, (_, i) => question(`Q${String(i + 1)}`));
  const { study, context } = setup(many);

  const answered = applyStudyAction(study, context, { type: "answer", selected: 0 });
  assert.deepEqual(answered, { kind: "changed", focus: "feedback-title", sync: true });
  assert.equal(study.records["Q1"]?.lastResult, "correct");
  assert.equal(study.records["Q1"].due, "2026-12-03");

  const reviewAgain = applyStudyAction(study, context, { type: "review-again" });
  assert.deepEqual(reviewAgain, {
    kind: "changed",
    focus: "question-title",
    announce: "Review again later in this session.",
    sync: true
  });
  assert.equal(study.records["Q1"].lastResult, "needs-review");
  assert.equal(study.records["Q1"].due, "2026-12-02");

  const short = setup([question("S1"), question("S2")]);
  applyStudyAction(short.study, short.context, { type: "answer", selected: 0 });
  const tomorrow = applyStudyAction(short.study, short.context, { type: "review-again" });
  assert.deepEqual(tomorrow, {
    kind: "changed",
    focus: "question-title",
    announce: "Review again tomorrow.",
    sync: true
  });
});

test("peeking a slide marks the subsequent attempt as assisted without scoring, and peek without slide reveals answer", () => {
  const withSlide = question("Q1", { page: 5 });
  const withoutSlide = question("Q2", { page: null, slideTitle: "" });
  const { study, context } = setup([withSlide, withoutSlide]);

  assert.deepEqual(applyStudyAction(study, context, { type: "peek-slide" }), {
    kind: "changed",
    focus: "hide-slide",
    sync: false
  });
  assert.equal(study.pendingPeeks["Q1"], true);
  assert.deepEqual(applyStudyAction(study, context, { type: "hide-slide" }), {
    kind: "changed",
    focus: "unknown-choice",
    sync: false
  });

  const assisted = applyStudyAction(study, context, { type: "answer", selected: 0 });
  assert.deepEqual(assisted, { kind: "changed", focus: "feedback-title", sync: true });
  assert.equal(study.records["Q1"]?.lastResult, "assisted");
  assert.equal(study.records["Q1"].recallAttempts, undefined);
  assert.equal(study.pendingPeeks["Q1"], undefined);

  assert.deepEqual(applyStudyAction(study, context, { type: "next" }), {
    kind: "changed",
    focus: "question-title",
    sync: false
  });
  const revealed = applyStudyAction(study, context, { type: "peek-slide" });
  assert.deepEqual(revealed, { kind: "changed", focus: "feedback-title", sync: true });
  assert.equal(study.records["Q2"]?.lastResult, "needs-review");
});

test("free-response draft updates, reveal, self-rating, parking, unparking, and queue-tomorrow", () => {
  const free = question("F1", { kind: "lecture", options: [], answer: null, selfAssess: true });
  const mcq = question("M1");
  const { study, context } = setup([free, mcq]);

  assert.deepEqual(applyStudyAction(study, context, { type: "update-draft", text: "My answer" }), {
    kind: "view-saved"
  });
  assert.equal(study.drafts["F1"]?.text, "My answer");

  const revealed = applyStudyAction(study, context, { type: "reveal-response", response: "My answer" });
  assert.deepEqual(revealed, { kind: "changed", focus: "feedback-title", sync: false });
  assert.equal(applyStudyAction(study, context, { type: "next" }).kind, "ignored");

  const rated = applyStudyAction(study, context, { type: "self-rate", rating: "easy" });
  assert.deepEqual(rated, { kind: "changed", focus: "question-title", sync: true });
  assert.equal(study.records["F1"]?.lastResult, "self-assessed");
  assert.equal(study.drafts["F1"].cleared, true);

  const parked = applyStudyAction(study, context, { type: "park-toggle" });
  assert.deepEqual(parked, { kind: "changed", focus: "question-title", announce: "Question parked.", sync: true });
  assert.equal(study.records["M1"]?.parked, true);

  study.mode = "parked";
  study.sessions["parked"] = { items: [{ id: "M1", retry: false }], index: 0, selected: null, feedback: null };
  const unparked = applyStudyAction(study, context, { type: "park-toggle" });
  assert.deepEqual(unparked, {
    kind: "changed",
    announce: "Question unparked.",
    sync: true,
    closeParked: { focusId: undefined }
  });
  assert.equal(study.records["M1"].parked, false);

  const early = setup([question("E1")], {
    records: { E1: { firstSeen: "2026-12-01", due: "2026-12-02", syncReviewedAt: 10 } }
  });
  const queued = applyStudyAction(early.study, early.context, { type: "queue-tomorrow" });
  assert.deepEqual(queued, {
    kind: "changed",
    focus: "question-title",
    announce: "Tomorrow’s review is ready.",
    sync: true
  });
  assert.ok((early.study.records["E1"]?.reviewRequestedAt ?? 0) > 10);
});

test("applyViewAction validates filter bounds, focuses every mode switch, and shuffles parked sessions eagerly", () => {
  const { bank, study, context } = setup(
    [question("Q1", { lecture: 2, kind: "original", paper: "S24", number: 1, examPage: 1 })],
    { records: { Q1: { parked: true, syncParkedAt: 100 } } }
  );
  const viewContext = { bank, course: context.course, now: context.env.now, random: context.env.random };
  assert.equal(applyViewAction(study, viewContext, { type: "set-lecture", lecture: "99" }).kind, "ignored");
  assert.equal(applyViewAction(study, viewContext, { type: "set-lecture", lecture: "2" }).kind, "changed");
  assert.equal(study.lecture, "2");
  assert.equal(applyViewAction(study, viewContext, { type: "set-paper", paper: "NOPE" }).kind, "ignored");
  assert.deepEqual(applyViewAction(study, viewContext, { type: "set-mode", mode: "settings" }), {
    kind: "changed",
    focus: "settings-title",
    sync: false
  });
  assert.deepEqual(applyViewAction(study, viewContext, { type: "set-mode", mode: "parked" }), {
    kind: "changed",
    focus: "parked-title",
    sync: false
  });
  assert.deepEqual(
    applyViewAction(study, viewContext, {
      type: "open-parked",
      questionId: "Q1",
      filter: { query: "", origin: "all", sort: "recent" }
    }),
    { kind: "changed", focus: "question-title", sync: false }
  );
  assert.equal(study.sessions["parked"]?.items[0]?.optionOrder?.length, 4);
});
