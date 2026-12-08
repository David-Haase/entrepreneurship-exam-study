import assert from "node:assert/strict";
import { test } from "node:test";
import { createBankIndex, type BankIndex } from "../../src/client/core/bank.ts";
import {
  diversify,
  orderNewQuestions,
  prioritizeRequestedReviews,
  startPracticeSession,
  updateSavedStudyOrder
} from "../../src/client/core/queue.ts";
import { defaultReviewSettings, defaultSamplingPreferences } from "../../src/client/core/records.ts";
import {
  addRetry,
  changeDay,
  preparePreviewStudy,
  prepareStudy,
  skipUnavailable
} from "../../src/client/core/session.ts";
import type { ScenarioSample, Session, StudyState } from "../../src/client/core/types.ts";
import { createTabView } from "../../src/client/core/view-state.ts";
import { course, indexOf, question } from "./fakes.ts";

function makeStudy(overrides: Partial<StudyState> = {}): StudyState {
  return {
    ...createTabView(),
    day: "2026-12-01",
    records: {},
    reviewSettings: defaultReviewSettings,
    ...overrides
  };
}

const draftEnv = { preciseNow: () => 1000, writerId: "tab-1" };

test("diversify round-robins across lecture/kind buckets, and orderNewQuestions keeps lecture 0 last with exact random count", () => {
  const cards = [
    question("L0", { lecture: 0, page: 1 }),
    question("L1b", { lecture: 1, page: 10, kind: "generated" }),
    question("L1a", { lecture: 1, page: 2, kind: "generated" }),
    question("L2o", { lecture: 2, page: 4, kind: "original", paper: "S24", number: 1, examPage: 1 })
  ];
  let calls = 0;
  const counted = () => {
    calls += 1;
    return 0.25;
  };
  const slideOrdered = orderNewQuestions(cards, "slide", counted);
  assert.equal(calls, 0);
  assert.deepEqual(
    slideOrdered.map(item => item.id),
    ["L1a", "L1b", "L2o", "L0"]
  );

  const shuffled = orderNewQuestions(cards, "shuffle", counted);
  assert.equal(calls, cards.length - 1);
  assert.deepEqual(
    shuffled.map(item => item.lecture),
    [1, 1, 2, 0]
  );
  assert.deepEqual(
    orderNewQuestions(cards, "random", () => 0.25).map(item => item.lecture),
    [2, 1, 0, 1]
  );

  const mixed = [
    question("A1", { lecture: 1, kind: "generated" }),
    question("A2", { lecture: 1, kind: "generated" }),
    question("B1", { lecture: 1, kind: "lecture" }),
    question("C1", { lecture: 2, kind: "generated" })
  ];
  assert.deepEqual(
    diversify(mixed).map(item => item.id),
    ["A1", "B1", "C1", "A2"]
  );
});

test("startPracticeSession alternates due and new cards by due date and places requested reviews first oldest-first", () => {
  const bank = indexOf({
    schemaVersion: 1,
    id: "queue-bank",
    questions: [
      question("D2", { lecture: 1, page: 1 }),
      question("D1", { lecture: 2, page: 1 }),
      question("N1", { lecture: 1, page: 2 }),
      question("N2", { lecture: 1, page: 3 }),
      question("R2", { lecture: 1, page: 4 }),
      question("R1", { lecture: 1, page: 5 })
    ]
  });
  const study = makeStudy({
    records: {
      D2: { firstSeen: "2026-11-20", due: "2026-12-01" },
      D1: { firstSeen: "2026-11-20", due: "2026-11-29" },
      R2: { firstSeen: "2026-11-20", lastReviewed: "2026-12-01", syncReviewedAt: 10, reviewRequestedAt: 300 },
      R1: { firstSeen: "2026-11-20", lastReviewed: "2026-12-01", syncReviewedAt: 10, reviewRequestedAt: 200 }
    }
  });
  const session = startPracticeSession(study, bank, { questionOrder: "slide", random: () => 0 });
  assert.deepEqual(
    session.items.slice(0, 2).map(item => item.id),
    ["R1", "R2"]
  );
  assert.equal(session.items[2]?.id, "D1");
  assert.equal(session.items[3]?.id, "N1");
  assert.equal(session.items[4]?.id, "D2");
  assert.equal(session.items[5]?.id, "N2");
});

test("updateSavedStudyOrder reorders only pending unseen non-retry items and prioritizeRequestedReviews preserves in-progress card", () => {
  const bank = indexOf({
    schemaVersion: 1,
    id: "reorder-bank",
    questions: [
      question("Q1", { page: 5 }),
      question("Q2", { page: 2 }),
      question("Q3", { page: 1 }),
      question("Q4", { page: 9 })
    ]
  });
  const study = makeStudy({
    records: { Q4: { firstSeen: "2026-11-25", syncReviewedAt: 10, reviewRequestedAt: 50 } }
  });
  const session: Session = {
    questionOrder: "shuffle",
    items: [
      { id: "Q1", retry: false, optionOrder: [0, 1, 2, 3] },
      { id: "Q2", retry: false },
      { id: "Q3", retry: false }
    ],
    index: 0,
    selected: null,
    feedback: null
  };
  updateSavedStudyOrder(session, study, bank, { questionOrder: "slide", random: () => 0 });
  assert.deepEqual(
    session.items.map(item => item.id),
    ["Q3", "Q2", "Q1"]
  );

  session.items[0] = { id: "Q3", retry: false, optionOrder: [1, 0, 2, 3] };
  prioritizeRequestedReviews(session, study, bank);
  assert.deepEqual(
    session.items.slice(0, 2).map(item => item.id),
    ["Q3", "Q4"]
  );
});

test("changeDay keeps only answered or active sessions, and skipUnavailable clears per-card state on each advance", () => {
  const bank = indexOf({
    schemaVersion: 1,
    id: "session-bank",
    questions: [question("Q1"), question("Q2"), question("Q3")]
  });
  const active: Session = {
    items: [
      { id: "Q1", retry: false },
      { id: "Q2", retry: false }
    ],
    index: 0,
    selected: 1,
    feedback: null,
    openPeekId: "Q1",
    response: "draft"
  };
  const answered: Session = {
    items: [{ id: "Q3", retry: false }],
    index: 0,
    selected: 0,
    feedback: { title: "Correct" }
  };
  const idle: Session = { items: [{ id: "Q2", retry: false }], index: 0, selected: null, feedback: null };
  const study = makeStudy({
    sessions: { "practice/all/all/all": active, "practice/1/all/all": answered, "practice/2/all/all": idle },
    records: { Q1: { firstSeen: "2026-12-01", parked: true } }
  });

  changeDay(study, "2026-12-02");
  assert.equal(study.day, "2026-12-02");
  assert.deepEqual(Object.keys(study.sessions).sort(), ["practice/1/all/all", "practice/all/all/all"]);

  skipUnavailable(active, study, bank, draftEnv);
  assert.equal(active.index, 1);
  assert.equal(active.selected, null);
  assert.equal(active.openPeekId, null);
  assert.equal(active.response, "");
  assert.equal(study.drafts["Q1"]?.cleared, true);

  const hiddenWithFeedback: Session = {
    items: [
      { id: "HIDDEN", retry: false },
      { id: "Q2", retry: false }
    ],
    index: 0,
    selected: 0,
    feedback: { title: "Correct" }
  };
  skipUnavailable(hiddenWithFeedback, study, bank, draftEnv);
  assert.equal(hiddenWithFeedback.index, 1);
  assert.equal(hiddenWithFeedback.feedback, null);
});

test("addRetry inserts after 10 to 15 available cards with eager optionOrder and skips when short, disabled, or already a retry", () => {
  const cards = Array.from({ length: 20 }, (_, i) => question(`Q${String(i + 1)}`));
  const bank = indexOf({ schemaVersion: 1, id: "retry-bank", questions: cards });
  const study = makeStudy();
  const random = () => 0;
  const longSession: Session = {
    items: cards.map(item => ({ id: item.id, retry: false })),
    index: 0,
    selected: null,
    feedback: null
  };
  const first = longSession.items[0];
  assert.ok(first);
  assert.equal(addRetry(longSession, first, { study, bank, random }), true);
  const inserted = longSession.items[16];
  assert.ok(inserted);
  assert.equal(inserted.id, "Q1");
  assert.equal(inserted.retry, true);
  assert.equal(inserted.optionOrder?.length, 4);

  assert.equal(addRetry(longSession, { id: "Q1", retry: true }, { study, bank, random }), false);
  const noRetryStudy = makeStudy({ reviewSettings: { ...defaultReviewSettings, retry: false } });
  assert.equal(addRetry(longSession, first, { study: noRetryStudy, bank, random }), false);

  const shortSession: Session = {
    items: cards.slice(0, 10).map(item => ({ id: item.id, retry: false })),
    index: 0,
    selected: null,
    feedback: null
  };
  assert.equal(addRetry(shortSession, first, { study, bank, random }), false);

  const tenth = cards[10];
  assert.ok(tenth);
  shortSession.items.push({ id: tenth.id, retry: false });
  study.records[tenth.id] = { firstSeen: "2026-11-24", due: study.day };
  assert.equal(addRetry(shortSession, first, { study, bank, random, reviewsPaused: true }), false);
  assert.equal(addRetry(shortSession, first, { study, bank, random }), true);
});

test("startPracticeSession shuffles options eagerly so prepareStudy makes zero random calls on existing sessions", () => {
  const variantPair: readonly ScenarioSample[] = [
    { id: "v2", stem: "V2 stem", explanation: "V2 exp", options: ["A", "B", "C", "D"], answer: 1 },
    { id: "v3", stem: "V3 stem", explanation: "V3 exp", options: ["A", "B", "C", "D"], answer: 2 }
  ];
  const bank: BankIndex = createBankIndex(
    {
      bank: { schemaVersion: 1, id: "eager-bank", questions: [question("Q1"), question("Q2")] },
      custom: false,
      variants: new Map([["Q1", variantPair]])
    },
    course
  );
  const sampling = defaultSamplingPreferences();
  const study = makeStudy({ records: { Q1: { recallCorrect: 1, due: "2026-12-01" } } });
  const session = startPracticeSession(study, bank, { questionOrder: "slide", random: () => 0.2, sampling });

  assert.equal(session.items.length, 2);
  for (const item of session.items) {
    assert.equal(item.optionOrder?.length, 4);
    assert.deepEqual([...(item.optionOrder ?? [])].sort(), [0, 1, 2, 3]);
  }
  assert.equal(session.items[0]?.sampleNumber, 2);

  const neverRandom = () => {
    throw new Error("prepareStudy should not draw random numbers for an existing session");
  };
  const card = prepareStudy(study, bank, {
    sampling,
    questionOrder: "slide",
    reviewsPaused: false,
    env: { ...draftEnv, random: neverRandom },
    preview: false
  });
  assert.ok(card);
  assert.equal(card.canonical.id, "Q1");
  assert.equal(card.sampleNumber, 2);
  assert.deepEqual(card.optionOrder, session.items[0].optionOrder);
});

test("preparePreviewStudy builds a deterministic fixed demo session without randomness", () => {
  const bank = indexOf({
    schemaVersion: 1,
    id: "preview-bank",
    questions: [question("Q2", { lecture: 2, page: 1 }), question("Q1", { lecture: 1, page: 1 })]
  });
  const study = makeStudy();
  const preview = preparePreviewStudy(study, bank);
  assert.ok(preview.card);
  assert.equal(preview.card.canonical.id, "Q1");
  assert.equal(preview.card.sampleNumber, 0);
  assert.deepEqual(preview.card.optionOrder, [0, 1, 2, 3]);
  assert.equal(preview.session.items.length, 1);
  assert.deepEqual(preview.session.items[0]?.optionOrder, [0, 1, 2, 3]);
});

test("restoring feedback skips a sample that was removed from the course", () => {
  const bank = {
    ...indexOf({ schemaVersion: 1, id: "shorter-bank", questions: [question("Q1"), question("Q2")] }),
    variants: new Map<string, readonly ScenarioSample[]>([
      ["Q1", [{ id: "v2", stem: "V2 stem", explanation: "V2 exp", options: ["A", "B", "C", "D"], answer: 1 }]]
    ])
  };
  const sampling = defaultSamplingPreferences();
  const study = makeStudy();
  const order = { questionOrder: "slide", random: () => 0.2, sampling } as const;
  const session = startPracticeSession(study, bank, order);
  session.feedback = { title: "Correct", sample: 3 };
  const card = prepareStudy(study, bank, {
    ...order,
    reviewsPaused: false,
    env: { ...draftEnv, random: order.random },
    preview: false
  });
  assert.equal(card?.canonical.id, "Q2");
  assert.equal(session.feedback, null);
});
