import assert from "node:assert/strict";
import { test } from "node:test";
import { selectEmptyView } from "../../src/client/core/card-controls.ts";
import { selectCardView, type CardView } from "../../src/client/core/card-view.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { defaultReviewSettings } from "../../src/client/core/records.ts";
import { createHistoryCard, type ActiveCard } from "../../src/client/core/session.ts";
import { resolveStudyKey, type KeyInput, type StudyKeyContext } from "../../src/client/core/shortcuts.ts";
import type { Question, Session, StudyState } from "../../src/client/core/types.ts";
import { createTabView } from "../../src/client/core/view-state.ts";
import { indexOf, question } from "./fakes.ts";

const sampleCourse: CourseLabels = {
  lectureNames: { "1": "Intro" },
  nameOnlyLectures: [0],
  paperNames: { S24: "Summer 2024" }
};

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
  const bank = indexOf({ schemaVersion: 1, id: "vm-bank", title: "VM bank", questions: [cardQuestion] });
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

  const bank = indexOf({ schemaVersion: 1, id: "h-bank", title: "History bank", questions: [question("Q1")] });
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

  assert.equal(selectEmptyView(bank, study).title, "Caught up for now");
  assert.equal(selectEmptyView(bank, study).actionLabel, "Review tomorrow’s card");
  assert.equal(selectEmptyView(bank, { ...study, lecture: "9" }).title, "No questions match");
  assert.equal(
    selectEmptyView(bank, { ...study, records: { Q1: { parked: true } } }).title,
    "All matching questions are parked"
  );
});

test("resolveStudyKey maps digits, help key 5/6, lowercase r, f in either case, and ignores modifiers, repeats and editable targets", () => {
  const fourOpt = makeCardView(question("Q4"));
  assert.deepEqual(resolveStudyKey(keyEvent("1"), keyContext(fourOpt)), {
    kind: "action",
    action: { type: "answer", selected: 3 }
  });
  assert.deepEqual(resolveStudyKey(keyEvent("5"), keyContext(fourOpt)), {
    kind: "action",
    action: { type: "peek-slide" }
  });

  const fiveOpt = makeCardView(question("Q5", { kind: "lecture", options: ["A", "B", "C", "D", "E"], answer: 1 }));
  assert.deepEqual(resolveStudyKey(keyEvent("5"), keyContext(fiveOpt)), {
    kind: "action",
    action: { type: "answer", selected: 0 }
  });
  assert.deepEqual(resolveStudyKey(keyEvent("6"), keyContext(fiveOpt)), {
    kind: "action",
    action: { type: "peek-slide" }
  });

  const answered = makeCardView(
    question("Q4"),
    { selected: 0, feedback: { title: "Correct" } },
    { records: { Q4: { firstSeen: "2026-12-01", lastResult: "correct" } } }
  );
  assert.deepEqual(resolveStudyKey(keyEvent("r"), keyContext(answered)), {
    kind: "action",
    action: { type: "review-again" }
  });
  assert.equal(resolveStudyKey(keyEvent("R"), keyContext(answered)), null);
  assert.deepEqual(resolveStudyKey(keyEvent("Enter"), keyContext(answered)), {
    kind: "action",
    action: { type: "next" }
  });
  assert.equal(resolveStudyKey(keyEvent("Enter"), keyContext(answered, { interactiveTarget: true })), null);
  assert.deepEqual(resolveStudyKey(keyEvent("F"), keyContext(answered, { slideExpandable: true })), {
    kind: "expand-slide"
  });
  assert.deepEqual(resolveStudyKey(keyEvent("f"), keyContext(null, { slideViewerOpen: true })), {
    kind: "close-viewer"
  });
  assert.equal(resolveStudyKey(keyEvent("1", { ctrlKey: true }), keyContext(fourOpt)), null);
  assert.equal(resolveStudyKey(keyEvent("1", { repeat: true }), keyContext(fourOpt)), null);
  assert.equal(resolveStudyKey(keyEvent("1"), keyContext(fourOpt, { editableTarget: true })), null);
  assert.equal(resolveStudyKey(keyEvent("1"), keyContext(fourOpt, { enabled: false })), null);
});
