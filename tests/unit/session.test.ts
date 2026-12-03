import assert from "node:assert/strict";
import { test } from "node:test";
import {
  diversify,
  orderNewQuestions,
  prioritizeRequestedReviews,
  startPracticeSession,
  updateSavedStudyOrder
} from "../../src/client/core/queue.ts";
import { defaultReviewSettings } from "../../src/client/core/records.ts";
import { addRetry, changeDay, skipUnavailable } from "../../src/client/core/session.ts";
import type { Session, StudyState } from "../../src/client/core/types.ts";
import { createTabView } from "../../src/client/core/view-state.ts";
import { indexOf, question } from "./fakes.ts";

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
    title: "Queue bank",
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
  const session = startPracticeSession(study, bank, () => 0);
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
    title: "Reorder bank",
    questions: [
      question("Q1", { page: 5 }),
      question("Q2", { page: 2 }),
      question("Q3", { page: 1 }),
      question("Q4", { page: 9 })
    ]
  });
  const study = makeStudy({
    questionOrder: "slide",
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
  updateSavedStudyOrder(session, study, bank, () => 0);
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
    title: "Session bank",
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
});

test("addRetry inserts after 10 to 15 available cards and skips retries when short, disabled, or already a retry", () => {
  const cards = Array.from({ length: 20 }, (_, i) => question(`Q${String(i + 1)}`));
  const bank = indexOf({ schemaVersion: 1, id: "retry-bank", title: "Retry bank", questions: cards });
  const study = makeStudy();
  const longSession: Session = {
    items: cards.map(item => ({ id: item.id, retry: false })),
    index: 0,
    selected: null,
    feedback: null
  };
  const first = longSession.items[0];
  assert.ok(first);
  assert.equal(addRetry(longSession, first, study, bank), true);
  assert.deepEqual(longSession.items[16], { id: "Q1", retry: true });

  assert.equal(addRetry(longSession, { id: "Q1", retry: true }, study, bank), false);
  const noRetryStudy = makeStudy({ reviewSettings: { ...defaultReviewSettings, retry: false } });
  assert.equal(addRetry(longSession, first, noRetryStudy, bank), false);

  const shortSession: Session = {
    items: cards.slice(0, 10).map(item => ({ id: item.id, retry: false })),
    index: 0,
    selected: null,
    feedback: null
  };
  assert.equal(addRetry(shortSession, first, study, bank), false);
});
