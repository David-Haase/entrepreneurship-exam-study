import assert from "node:assert/strict";
import { test } from "node:test";
import { selectCardView } from "../../src/client/core/card-view.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { defaultReviewSettings, defaultSamplingPreferences } from "../../src/client/core/records.ts";
import { prepareStudy } from "../../src/client/core/session.ts";
import { applyStudyAction, type StudyAction, type StudyActionContext } from "../../src/client/core/study-actions.ts";
import type { Question, StudyState } from "../../src/client/core/types.ts";
import { applyViewAction } from "../../src/client/core/view-actions.ts";
import { createTabView } from "../../src/client/core/view-state.ts";
import { indexOf, question, sampleCourseLabels } from "./fakes.ts";

const sampleCourse: CourseLabels = sampleCourseLabels;

function setup(questions: Question[], studyOverrides: Partial<StudyState> = {}) {
  const bank = indexOf({ schemaVersion: 1, id: "act-bank", questions });
  let seq = 0;
  const context: Omit<StudyActionContext, "displayedCard"> = {
    bank,
    sampling: defaultSamplingPreferences(),
    questionOrder: "slide",
    reviewsPaused: false,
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
  const display = () => prepareStudy(study, bank, { ...context, preview: false });
  const act = (action: StudyAction) => applyStudyAction(study, { ...context, displayedCard: display() }, action);
  return { bank, context, study, act, display };
}

test("answering correctly, reviewing again, and continuing advance progress and announce retry vs tomorrow", () => {
  const many = Array.from({ length: 14 }, (_, i) => question(`Q${String(i + 1)}`));
  const { study, act } = setup(many);

  const answered = act({ type: "answer", selected: 0 });
  assert.deepEqual(answered, { kind: "changed", focus: "feedback-title", sync: true });
  assert.equal(study.records["Q1"]?.lastResult, "correct");
  assert.equal(study.records["Q1"].due, "2026-12-03");

  const reviewAgain = act({ type: "review-again" });
  assert.deepEqual(reviewAgain, {
    kind: "changed",
    focus: "question-title",
    announce: "Review again later in this session.",
    sync: true
  });
  assert.equal(study.records["Q1"].lastResult, "needs-review");
  assert.equal(study.records["Q1"].due, "2026-12-02");

  const short = setup([question("S1"), question("S2")]);
  short.act({ type: "answer", selected: 0 });
  const tomorrow = short.act({ type: "review-again" });
  assert.deepEqual(tomorrow, {
    kind: "changed",
    focus: "question-title",
    announce: "Review again tomorrow.",
    sync: true
  });
});

test("an answer for a replaced session entry leaves progress untouched", () => {
  const { study, context, display, act } = setup([question("Q1"), question("Q2")]);
  const displayedCard = display();
  assert.equal(displayedCard?.question.id, "Q1");
  assert.equal(act({ type: "park-toggle" }).kind, "changed");
  assert.equal(applyStudyAction(study, { ...context, displayedCard }, { type: "answer", selected: 0 }).kind, "ignored");
  assert.equal(study.records["Q2"], undefined);
});

test("peeking a slide marks the subsequent attempt as assisted without scoring, and peek without slide reveals answer", () => {
  const withSlide = question("Q1", { page: 5 });
  const withoutSlide = question("Q2", { page: null, slideTitle: "" });
  const { study, act } = setup([withSlide, withoutSlide]);

  assert.deepEqual(act({ type: "peek-slide" }), {
    kind: "changed",
    focus: "hide-slide",
    sync: false
  });
  assert.equal(study.pendingPeeks["Q1"], true);
  assert.deepEqual(act({ type: "hide-slide" }), {
    kind: "changed",
    focus: "unknown-choice",
    sync: false
  });

  const assisted = act({ type: "answer", selected: 0 });
  assert.deepEqual(assisted, { kind: "changed", focus: "feedback-title", sync: true });
  assert.equal(study.records["Q1"]?.lastResult, "assisted");
  assert.equal(study.records["Q1"].recallAttempts, undefined);
  assert.equal(study.pendingPeeks["Q1"], undefined);

  assert.deepEqual(act({ type: "next" }), {
    kind: "changed",
    focus: "question-title",
    sync: false
  });
  const revealed = act({ type: "peek-slide" });
  assert.deepEqual(revealed, { kind: "changed", focus: "feedback-title", sync: true });
  assert.equal(study.records["Q2"]?.lastResult, "needs-review");
});

test("slide-backed recording cards without a hosted transcript use slide peek and assisted labels", () => {
  const slideRecording = question("R1", {
    lecture: 1,
    kind: "recording",
    page: 5,
    transcript: { start: 10, end: 30 }
  });
  const { bank, context, study, act, display } = setup([slideRecording]);
  const before = display();
  assert.ok(before);
  const beforeView = selectCardView(before, {
    bank,
    study,
    course: context.course,
    shortcuts: true,
    autoSlidePreview: true
  });
  assert.equal(beforeView.controls.unknownLabel, "Practice with slide");

  assert.equal(act({ type: "peek-slide" }).kind, "changed");
  assert.equal(study.pendingPeeks["R1"], true);
  assert.equal(act({ type: "transcript-opened", questionId: "R1" }).kind, "ignored");
  assert.equal(act({ type: "answer", selected: 0 }).kind, "changed");
  assert.equal(study.sessions["practice/all/all/all"]?.feedback?.title, "Practiced with slide");
});

test("free-response draft updates, reveal, self-rating, parking and unparking", () => {
  const free = question("F1", { kind: "lecture", options: [], answer: null, selfAssess: true });
  const mcq = question("M1");
  const { study, act } = setup([free, mcq]);

  assert.deepEqual(act({ type: "update-draft", text: "My answer" }), {
    kind: "view-saved"
  });
  assert.equal(study.drafts["F1"]?.text, "My answer");

  const revealed = act({ type: "reveal-response", response: "My answer" });
  assert.deepEqual(revealed, { kind: "changed", focus: "feedback-title", sync: false });
  assert.equal(act({ type: "next" }).kind, "ignored");

  const rated = act({ type: "self-rate", rating: "easy" });
  assert.deepEqual(rated, { kind: "changed", focus: "question-title", sync: true });
  assert.equal(study.records["F1"]?.lastResult, "self-assessed");
  assert.equal(study.drafts["F1"].cleared, true);

  const parked = act({ type: "park-toggle" });
  assert.deepEqual(parked, { kind: "changed", focus: "question-title", announce: "Question parked.", sync: true });
  assert.equal(study.records["M1"]?.parked, true);

  study.mode = "parked";
  study.sessions["parked"] = { items: [{ id: "M1", retry: false }], index: 0, selected: null, feedback: null };
  const unparked = act({ type: "park-toggle" });
  assert.deepEqual(unparked, {
    kind: "changed",
    announce: "Question unparked.",
    sync: true,
    closeParked: { focusId: undefined }
  });
  assert.equal(study.records["M1"].parked, false);
});

test("queueing tomorrow's reviews works in mixed practice and is ignored while paused", () => {
  const early = setup([question("E1")], {
    records: { E1: { firstSeen: "2026-12-01", due: "2026-12-02", syncReviewedAt: 10 } }
  });
  const before = structuredClone(early.study.records);
  assert.deepEqual(
    applyStudyAction(
      early.study,
      { ...early.context, reviewsPaused: true, displayedCard: null },
      { type: "queue-tomorrow" }
    ),
    { kind: "ignored" }
  );
  assert.deepEqual(early.study.records, before);
  const queued = early.act({ type: "queue-tomorrow" });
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
  assert.equal(applyViewAction(study, viewContext, { type: "set-lectures", lectures: ["99"] }).kind, "ignored");
  assert.equal(applyViewAction(study, viewContext, { type: "set-lectures", lectures: ["2"] }).kind, "changed");
  assert.deepEqual(study.lectures, ["2"]);
  assert.equal(applyViewAction(study, viewContext, { type: "set-papers", papers: ["NOPE"] }).kind, "ignored");
  assert.equal(applyViewAction(study, viewContext, { type: "set-origins", origins: ["bogus"] }).kind, "ignored");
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
