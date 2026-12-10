import assert from "node:assert/strict";
import { test } from "node:test";
import type { Variants } from "../../src/client/core/bank-schema.ts";
import { createBankIndex, noVariants } from "../../src/client/core/bank.ts";
import {
  createExam,
  defaultExamConfig,
  examMinutes,
  examPool,
  examQuestionCount,
  type ExamConfig,
  type ExamDraw
} from "../../src/client/core/exam/selection.ts";
import {
  createActiveExam,
  examRemainingSec,
  goToQuestion,
  gradeExam,
  pauseExam,
  readActiveExam,
  resumeExam,
  selectAnswer,
  type ActiveExam
} from "../../src/client/core/exam/session.ts";
import { defaultSamplingPreferences } from "../../src/client/core/records.ts";
import type { Bank, Question } from "../../src/client/core/types.ts";
import { createPastExam, defaultPastExamConfig, pastExamPapers } from "../../src/client/core/exam/past.ts";
import { examReview } from "../../src/client/core/exam/review.ts";
import { attemptStats } from "../../src/client/core/exam/stats.ts";
import { createExamStore } from "../../src/client/state/exam-store.ts";
import { createProgressStore } from "../../src/client/state/progress-store.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import { maxExamItems } from "../../src/shared/exams.ts";
import { course, memoryStorage, question, sampleCourseLabels } from "./fakes.ts";

const series = (prefix: string, count: number, fields: Parameters<typeof question>[1] = {}) =>
  Array.from({ length: count }, (_, index) =>
    question(`${prefix}${String(index + 1)}`, { number: index + 1, ...fields })
  );

const examBank: Bank = {
  schemaVersion: 1,
  id: "exam-bank",
  questions: [
    ...series("G", 12),
    ...series("A", 9, { kind: "original", paper: "A" }),
    ...series("B", 12, { kind: "original", paper: "B" }),
    question("free", { options: [], answer: null }),
    question("ungraded", { ungraded: true })
  ]
};
const bank = createBankIndex({ bank: examBank, custom: false, variants: noVariants }, course);
const draw: ExamDraw = {
  id: "exam-1",
  now: 0,
  records: {},
  sampling: defaultSamplingPreferences(),
  random: () => 0,
  course: sampleCourseLabels,
  scope: { hidden: () => false, historical: () => false, historicalIncluded: true }
};
const config = (fields: Partial<ExamConfig>): ExamConfig => ({ ...defaultExamConfig, minutes: 15, ...fields });

function drawnExam(fields: Partial<ExamConfig>, overrides: Partial<ExamDraw> = {}): ActiveExam {
  const exam = createExam(bank, config(fields), { ...draw, ...overrides });
  assert.ok(exam);
  return exam;
}

test("each length keeps the exam's pace of 35 questions per hour", () => {
  assert.deepEqual(examMinutes.map(examQuestionCount), [9, 18, 26, 35, 53]);
});

test("grading compares the chosen option with the answer key, not with its shuffled position", () => {
  let exam = drawnExam({ origins: ["generated"] });
  const [first, second] = exam.items;
  assert.deepEqual(first?.optionOrder, [1, 2, 3, 0]);
  exam = selectAnswer(exam, 0);
  exam = selectAnswer(goToQuestion(exam, 1), second?.optionOrder[0] ?? 0);
  assert.deepEqual(
    gradeExam(exam, bank, 1000)
      .items.map(item => [item.selected, item.correct])
      .slice(0, 3),
    [
      [0, true],
      [1, false],
      [null, false]
    ]
  );
});

test("a whole past paper keeps its order while a paper with parked questions is shuffled", () => {
  const ids = (exam: ActiveExam) => exam.items.map(item => item.id);
  assert.deepEqual(
    ids(drawnExam({ papers: ["A"] })),
    series("A", 9).map(item => item.id)
  );
  const parked = { B1: { parked: true }, B2: { parked: true }, B3: { parked: true } };
  const partial = ids(drawnExam({ papers: ["B"] }, { records: parked }));
  assert.deepEqual([...partial].sort(), ["B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12"].sort());
  assert.notDeepEqual(partial, ["B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12"]);
});

test("the pool leaves out free-response, ungraded and parked questions", () => {
  const size = (fields: Partial<ExamConfig>) =>
    examPool(bank, { A1: { parked: true } }, config(fields), draw.scope).length;
  assert.equal(size({}), 12 + 8 + 12);
  assert.equal(size({ includeParked: true }), 12 + 9 + 12);
  assert.equal(size({ papers: ["B"] }), 12);
});

test("hidden questions leave sampled exams, stay unscored in a whole paper and drop out of the score", () => {
  const scope = { ...draw.scope, hidden: (q: Question) => q.id === "A1" || q.id === "G1" };
  const sampled = drawnExam({ minutes: 30 }, { scope }).items.map(item => item.id);
  assert.ok(!sampled.includes("A1") && !sampled.includes("G1"));
  const paper = gradeExam(drawnExam({ papers: ["A"] }, { scope }), bank, 1000);
  assert.equal(paper.items[0]?.id, "A1");
  const scoring = (id: string) => id !== "A1";
  assert.deepEqual(attemptStats(paper, scoring), {
    total: 8,
    correct: 0,
    wrong: 0,
    unanswered: 8,
    unscored: 1,
    percent: 0
  });
  const review = examReview(paper, bank, { course: sampleCourseLabels, scoring, filter: "wrong" });
  assert.deepEqual(review.counts, { all: 9, wrong: 8, correct: 0 });
  assert.ok(!review.items.some(item => item.outcome === "unscored"));
});

test("past exams list papers newest first and pace the selected paper in question order", () => {
  const paper = series("S24", 35, { kind: "original", paper: "S24" });
  const dated = createBankIndex(
    {
      bank: {
        ...examBank,
        questions: [
          ...["S23", "W22", "W23"].map(code => question(code, { kind: "original", paper: code, number: 1 })),
          ...paper.toReversed()
        ]
      },
      custom: false,
      variants: noVariants
    },
    course
  );
  assert.deepEqual(pastExamPapers(dated), ["S24", "W23", "S23", "W22"]);
  const config = { ...defaultPastExamConfig, paper: "S24" };
  const scope = {
    ...draw.scope,
    historical: (q: Question) => Number(q.number) <= 3,
    historicalIncluded: false
  };
  const shorter = createPastExam(dated, config, { ...draw, scope });
  assert.ok(shorter);
  assert.deepEqual(
    shorter.items.map(item => item.id),
    paper.slice(3).map(item => item.id)
  );
  assert.equal(shorter.durationSec, 55 * 60);
  assert.equal(shorter.label, "Summer 2024 past exam · 32 questions");

  const full = createPastExam(dated, { ...config, excludeHistorical: false }, { ...draw, scope });
  assert.ok(full);
  assert.equal(full.items.length, 35);
  assert.equal(full.durationSec, 60 * 60);
  assert.deepEqual(full.items[0]?.optionOrder, [0, 1, 2, 3]);
});

test("whole imported papers can start only within the saved exam limit", () => {
  const config = { ...defaultPastExamConfig, paper: "C" };
  const imported = (count: number) =>
    createBankIndex(
      {
        bank: { ...examBank, questions: series("C", count, { kind: "original", paper: "C" }) },
        custom: true,
        variants: noVariants
      },
      course
    );
  const allowed = imported(maxExamItems);
  const exam = createPastExam(allowed, config, draw);
  const restored = readActiveExam(JSON.stringify(exam), allowed);
  assert.ok(restored && restored !== "variants-missing");
  assert.equal(restored.items.length, maxExamItems);
  assert.equal(createPastExam(imported(maxExamItems + 1), config, draw), null);
});

test("a new active exam rejects attempts the saved format cannot load", () => {
  const exam = drawnExam({});
  const [first] = exam.items;
  assert.ok(first);
  const oversized = Array.from({ length: maxExamItems + 1 }, (_, index) => ({ ...first, id: `Q${String(index)}` }));
  const malformed = { ...first, selected: first.optionOrder.length };
  assert.equal(createActiveExam({ ...exam, items: oversized }, 0), null);
  assert.equal(createActiveExam({ ...exam, items: [first, first] }, 0), null);
  assert.equal(createActiveExam({ ...exam, items: [malformed] }, 0), null);
  assert.equal(createActiveExam(exam, -1), null);
  assert.deepEqual(readActiveExam(JSON.stringify(createActiveExam(exam, 0)), bank), exam);
});

test("a paused exam keeps its remaining time until it resumes", () => {
  const started = drawnExam({});
  const paused = pauseExam(started, 60_000);
  assert.equal(examRemainingSec(paused, 600_000), 15 * 60 - 60);
  assert.equal(examRemainingSec(resumeExam(paused, 600_000), 660_000), 15 * 60 - 120);
});

test("a saved exam resumes only against the bank revision it was drawn from", () => {
  const exam = drawnExam({});
  assert.deepEqual(readActiveExam(JSON.stringify(exam), bank), exam);
  assert.equal(readActiveExam(JSON.stringify({ ...exam, bankRevision: "older" }), bank), null);
});

function tabs(variants: Variants) {
  const { local, storage } = memoryStorage();
  const keys = storageKeys("unit", examBank.id);
  let examIds = 0;
  return (tabVariants = variants) => {
    const { store } = createProgressStore({
      storage,
      keys,
      device: { key: () => "d".repeat(64) },
      course,
      clock: { now: () => 1000 },
      preferences: { merge: () => false, reconcile: () => undefined, snapshot: () => undefined },
      storedCustomBank: () => null,
      report: error => {
        throw error;
      },
      hooks: { bankConfigured: () => undefined, staleTab: () => undefined, storageSaved: () => undefined }
    });
    store.configure({ bank: examBank, custom: false, variants: tabVariants });
    const exams = createExamStore({
      storage,
      store,
      sync: { queue: () => undefined },
      course: sampleCourseLabels,
      examScope: () => draw.scope,
      clock: { now: () => 5000 },
      random: () => 0.99,
      newExamId: () => `exam-${String((examIds += 1))}`,
      report: error => {
        throw error;
      },
      storageSaved: () => undefined
    });
    exams.refresh();
    return { store, exams, saved: () => local.items.get(keys.profile("d".repeat(64), examBank.id).activeExam) };
  };
}

test("an exam that needs variants survives their failed download and blocks starting another", async () => {
  const variant = { id: "v2" as const, stem: "Variant", options: ["W", "X", "Y", "Z"], answer: 2, explanation: "" };
  const openTab = tabs(new Map(series("G", 12).map(item => [item.id, [variant]])));
  const first = openTab();
  await first.exams.start(config({ origins: ["generated"], variantMode: "random" }));
  const saved = first.saved();

  const offline = openTab(noVariants);
  assert.equal(offline.exams.active(), null);
  assert.equal(offline.exams.needsReload(), true);
  await offline.exams.start(config({}));
  assert.deepEqual(offline.saved(), saved);
});

test("submitting refuses an exam that another tab replaced after the dialog opened", async () => {
  const openTab = tabs(noVariants);
  const first = openTab();
  await first.exams.start(config({}));
  const second = openTab();
  await second.exams.discard();
  await second.exams.start(config({ minutes: 30 }));

  assert.equal(await first.exams.submit("exam-1"), null);
  assert.equal((JSON.parse(first.saved() ?? "") as ActiveExam).id, "exam-2");
  assert.deepEqual(first.store.exams(), []);
});

test("a completed exam is saved once for every tab and in backups", async () => {
  const openTab = tabs(noVariants);
  const first = openTab();
  await first.exams.start(config({}));
  const second = openTab();
  const attempt = await first.exams.submit("exam-1");
  assert.ok(attempt);
  assert.equal(await second.exams.submit("exam-1"), null);

  second.store.reconcile();
  assert.deepEqual(second.store.exams(), [attempt]);
  const backup = second.store.exportProgress();
  assert.deepEqual(backup?.exams, [attempt]);
  const imported = first.store.importProgress(backup);
  assert.equal(imported.kind === "merged" && imported.examsAdded, 0);
});
