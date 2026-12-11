import assert from "node:assert/strict";
import { test } from "node:test";
import { selectEmptyView } from "../../src/client/core/card-controls.ts";
import { selectCardView, type CardView } from "../../src/client/core/card-view.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { defaultReviewSettings } from "../../src/client/core/records.ts";
import { createHistoryCard, type ActiveCard } from "../../src/client/core/session.ts";
import {
  helpKeyForOptionCount,
  resolveExamKey,
  resolveStudyKey,
  resolveTourKey,
  type ExamKeyContext,
  type KeyInput,
  type StudyKeyContext,
  type TourKeyContext
} from "../../src/client/core/shortcuts.ts";
import type { Question, Session, StudyState } from "../../src/client/core/types.ts";
import { createTabView } from "../../src/client/core/view-state.ts";
import { indexOf, question, sampleCourseLabels } from "./fakes.ts";

const sampleCourse: CourseLabels = sampleCourseLabels;

function keyEvent(key: string, overrides: Partial<KeyInput> = {}): KeyInput {
  return {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...overrides
  };
}

function keyContext(card: CardView | null, overrides: Partial<StudyKeyContext> = {}): StudyKeyContext {
  return {
    enabled: true,
    slideViewerOpen: false,
    dialogOpen: false,
    editableTarget: false,
    interactiveTarget: false,
    card,
    slideExpandable: false,
    ...overrides
  };
}

function makeCardView(
  cardQuestion: Question,
  sessionOverrides: Partial<Session> = {},
  studyOverrides: Partial<StudyState> = {}
) {
  const bank = indexOf({ schemaVersion: 1, id: "vm-bank", questions: [cardQuestion] });
  const entry = { id: cardQuestion.id, retry: false, optionOrder: cardQuestion.options.map((_, i) => i).reverse() };
  const session: Session = { items: [entry], index: 0, selected: null, feedback: null, ...sessionOverrides };
  const study: StudyState = {
    ...createTabView(),
    day: "2026-12-01",
    records: {},
    reviewSettings: defaultReviewSettings,
    ...studyOverrides
  };
  const active: ActiveCard = {
    canonical: cardQuestion,
    question: cardQuestion,
    sampleNumber: 0,
    optionOrder: entry.optionOrder,
    context: { kind: "session", mode: "practice", session, entry }
  };
  return selectCardView(active, { bank, study, course: sampleCourse, shortcuts: true, autoSlidePreview: true });
}

test("selectCardView computes choice labels, helpKey for 4 vs 5 options, history letters, and empty views", () => {
  const fourOpt = makeCardView(question("Q4"));
  assert.equal(fourOpt.controls.helpKey, "5");
  assert.deepEqual(
    fourOpt.choices.map(c => c.keyLabel),
    ["1", "2", "3", "4"]
  );

  const fiveOpt = makeCardView(question("Q5", { kind: "lecture", options: ["A", "B", "C", "D", "E"], answer: 1 }));
  assert.equal(fiveOpt.controls.helpKey, "6");

  const bank = indexOf({ schemaVersion: 1, id: "h-bank", questions: [question("Q1")] });
  const study: StudyState = {
    ...createTabView(),
    day: "2026-12-01",
    records: { Q1: { firstSeen: "2026-12-01", due: "2026-12-02", lastResult: "correct" } },
    reviewSettings: defaultReviewSettings
  };
  const firstQuestion = bank.questions[0];
  const firstRecord = study.records["Q1"];
  assert.ok(firstQuestion && firstRecord);
  const historyCard = createHistoryCard(firstQuestion, firstRecord, "2026-12-01");
  const historyVm = selectCardView(historyCard, {
    bank,
    study,
    course: sampleCourse,
    shortcuts: true,
    autoSlidePreview: true
  });
  assert.equal(historyVm.isHistory, true);
  assert.deepEqual(
    historyVm.choices.map(c => c.keyLabel),
    ["A", "B", "C", "D"]
  );
  assert.equal(historyVm.controls.nextHidden, true);

  assert.equal(selectEmptyView(bank, study, false).title, "Caught up for now");
  assert.equal(selectEmptyView(bank, study, false).actionLabel, "Review tomorrow’s card");
  assert.equal(selectEmptyView(bank, study, true).title, "No new cards or retries");
  assert.equal(selectEmptyView(bank, study, true).actionLabel, null);
  assert.equal(selectEmptyView(bank, { ...study, lectures: ["9"] }, true).title, "No questions match");
  assert.equal(
    selectEmptyView(bank, { ...study, records: { Q1: { parked: true } } }, true).title,
    "All matching questions are parked"
  );
});

test("resolveStudyKey maps digits without collision on 6+ options, supports r/R and f/F, and ignores modifiers", () => {
  const fourOpt = makeCardView(question("Q4"));
  assert.deepEqual(resolveStudyKey(keyEvent("1"), keyContext(fourOpt)), {
    kind: "action",
    action: { type: "answer", selected: 3 }
  });
  assert.deepEqual(resolveStudyKey(keyEvent("5"), keyContext(fourOpt)), {
    kind: "action",
    action: { type: "peek-slide" }
  });

  const sixOpt = makeCardView(question("Q6", { kind: "lecture", options: ["A", "B", "C", "D", "E", "F"], answer: 1 }));
  assert.equal(sixOpt.controls.helpKey, "7");
  assert.deepEqual(resolveStudyKey(keyEvent("5"), keyContext(sixOpt)), {
    kind: "action",
    action: { type: "answer", selected: 1 }
  });
  assert.deepEqual(resolveStudyKey(keyEvent("6"), keyContext(sixOpt)), {
    kind: "action",
    action: { type: "answer", selected: 0 }
  });
  assert.deepEqual(resolveStudyKey(keyEvent("7"), keyContext(sixOpt)), {
    kind: "action",
    action: { type: "peek-slide" }
  });

  const nineOpt = makeCardView(
    question("Q9", { kind: "lecture", options: ["1", "2", "3", "4", "5", "6", "7", "8", "9"], answer: 0 })
  );
  assert.equal(nineOpt.controls.helpKey, "0");
  assert.equal(helpKeyForOptionCount(10), "0");
  assert.deepEqual(resolveStudyKey(keyEvent("9"), keyContext(nineOpt)), {
    kind: "action",
    action: { type: "answer", selected: 0 }
  });
  assert.deepEqual(resolveStudyKey(keyEvent("0"), keyContext(nineOpt)), {
    kind: "action",
    action: { type: "peek-slide" }
  });

  const answered = makeCardView(
    question("Q4"),
    { selected: 0, feedback: { title: "Correct" } },
    { records: { Q4: { firstSeen: "2026-12-01", lastResult: "correct" } } }
  );
  for (const input of [keyEvent("r"), keyEvent("R"), keyEvent("R", { shiftKey: true })]) {
    assert.deepEqual(resolveStudyKey(input, keyContext(answered)), {
      kind: "action",
      action: { type: "review-again" }
    });
  }
  assert.deepEqual(resolveStudyKey(keyEvent("Enter"), keyContext(answered)), {
    kind: "action",
    action: { type: "next" }
  });
  assert.equal(resolveStudyKey(keyEvent("Enter", { shiftKey: true }), keyContext(answered)), null);
  assert.equal(resolveStudyKey(keyEvent("Enter"), keyContext(answered, { interactiveTarget: true })), null);
  assert.deepEqual(
    resolveStudyKey(keyEvent("F", { shiftKey: true }), keyContext(answered, { slideExpandable: true })),
    {
      kind: "expand-slide"
    }
  );
  assert.deepEqual(resolveStudyKey(keyEvent("f"), keyContext(null, { slideViewerOpen: true })), {
    kind: "close-viewer"
  });
  assert.equal(resolveStudyKey(keyEvent("1", { ctrlKey: true }), keyContext(fourOpt)), null);
  assert.equal(resolveStudyKey(keyEvent("1", { repeat: true }), keyContext(fourOpt)), null);
  assert.equal(resolveStudyKey(keyEvent("1"), keyContext(fourOpt, { editableTarget: true })), null);
  assert.equal(resolveStudyKey(keyEvent("1"), keyContext(fourOpt, { enabled: false })), null);
});

test("resolveTourKey shares shortcut rules with Study and obeys the shortcuts-off preference", () => {
  const step0: TourKeyContext = { enabled: true, step: 0, answered: false, optionCount: 4, interactiveTarget: false };
  const step1: TourKeyContext = { enabled: true, step: 1, answered: true, optionCount: 4, interactiveTarget: false };

  assert.deepEqual(resolveTourKey(keyEvent("2"), step0), { kind: "answer", position: 2 });
  assert.deepEqual(resolveTourKey(keyEvent("5"), step0), { kind: "peek" });
  assert.deepEqual(resolveTourKey(keyEvent("R", { shiftKey: true }), step1), { kind: "review-again" });
  assert.deepEqual(resolveTourKey(keyEvent("r"), step1), { kind: "review-again" });
  assert.deepEqual(resolveTourKey(keyEvent("F"), step1), { kind: "expand-slide" });
  assert.deepEqual(resolveTourKey(keyEvent("Enter"), step1), { kind: "advance" });
  assert.equal(resolveTourKey(keyEvent("Enter"), { ...step1, interactiveTarget: true }), null);

  assert.equal(resolveTourKey(keyEvent("1"), { ...step0, enabled: false }), null);
  assert.equal(resolveTourKey(keyEvent("5"), { ...step0, enabled: false }), null);
  assert.equal(resolveTourKey(keyEvent("r"), { ...step1, enabled: false }), null);
  assert.equal(resolveTourKey(keyEvent("R"), { ...step1, enabled: false }), null);
  assert.equal(resolveTourKey(keyEvent("f"), { ...step1, enabled: false }), null);
  assert.equal(resolveTourKey(keyEvent("Enter"), { ...step1, enabled: false }), null);
});

test("resolveExamKey answers by digit, moves with Space, Enter and arrows, submits a focused choice and leaves other focused controls alone", () => {
  const exam: ExamKeyContext = {
    enabled: true,
    dialogOpen: false,
    editableTarget: false,
    interactiveTarget: false,
    focusedChoice: null,
    index: 0,
    count: 9,
    optionCount: 4
  };
  assert.deepEqual(resolveExamKey(keyEvent("3"), exam), { kind: "answer", position: 3 });
  assert.equal(resolveExamKey(keyEvent("5"), exam), null);
  assert.deepEqual(resolveExamKey(keyEvent(" "), exam), { kind: "next" });
  assert.deepEqual(resolveExamKey(keyEvent("Enter"), { ...exam, index: 8 }), { kind: "next" });
  assert.equal(resolveExamKey(keyEvent(" "), { ...exam, interactiveTarget: true }), null);
  const onChoice = { ...exam, interactiveTarget: true, focusedChoice: 2 };
  assert.deepEqual(resolveExamKey(keyEvent(" "), onChoice), { kind: "submit", position: 2 });
  assert.deepEqual(resolveExamKey(keyEvent("Enter"), onChoice), { kind: "submit", position: 2 });
  assert.equal(resolveExamKey(keyEvent(" "), { ...onChoice, enabled: false }), null);
  assert.deepEqual(resolveExamKey(keyEvent("ArrowRight"), exam), { kind: "go", index: 1 });
  assert.equal(resolveExamKey(keyEvent("ArrowLeft"), exam), null);
  assert.equal(resolveExamKey(keyEvent("1"), { ...exam, enabled: false }), null);
  assert.equal(resolveExamKey(keyEvent("1"), { ...exam, dialogOpen: true }), null);
});
