import assert from "node:assert/strict";
import { test } from "node:test";
import { noVariants } from "../../src/client/core/bank.ts";
import type { Variants } from "../../src/client/core/bank-schema.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { createProgressStore } from "../../src/client/state/progress-store.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import { createStudyController, type StudyControllerDeps } from "../../src/client/state/study-controller.ts";
import { course, memoryStorage, sampleCourseLabels, settle, testBank } from "./fakes.ts";

const sampleCourse: CourseLabels = sampleCourseLabels;

function makeController(variants: Variants = noVariants, render?: StudyControllerDeps["hooks"]["render"]) {
  const { local, storage } = memoryStorage();
  const keys = storageKeys("unit", testBank.id);
  const events: string[] = [];
  const { store, studySession } = createProgressStore({
    storage,
    keys,
    device: { key: () => "dev-1" },
    course,
    clock: { now: () => 10_000 },
    preferences: { merge: () => false, reconcile: () => undefined, snapshot: () => undefined },
    storedCustomBank: () => null,
    report: error => {
      throw error;
    },
    hooks: {
      bankConfigured: () => events.push("configured"),
      staleTab: () => events.push("stale"),
      storageSaved: () => undefined
    }
  });
  store.configure({ bank: testBank, custom: false, variants });
  const controller = createStudyController({
    store,
    studySession,
    sync: { queue: () => events.push("sync") },
    questionOrder: () => "slide",
    reviewsPaused: () => false,
    course: sampleCourse,
    clock: { now: () => 10_000, date: () => new Date(2026, 11, 1, 10, 0), preciseNow: () => 10_000.5 },
    random: () => 0.1,
    writerId: "tab-1",
    hooks: {
      isSuspended: () => false,
      previewMode: () => null,
      render: (frame, focus) => {
        events.push(`render:${focus ?? "none"}`);
        render?.(frame, focus);
      },
      updateProgress: () => false,
      announce: message => events.push(`announce:${message}`),
      focusParkedRow: id => events.push(`focusParkedRow:${id}`),
      leaveScreen: mode => events.push(`leave:${mode}`)
    }
  });
  return { local, keys, store, studySession, controller, events };
}

test("study controller dispatches study and view actions, coordinates sync/render/leave, and blocks on stale revision", () => {
  const { local, keys, store, controller, events } = makeController();
  controller.refreshStudy();
  events.length = 0;

  controller.dispatch({ type: "answer", selected: 0 });
  assert.deepEqual(events, ["render:feedback-title", "sync"]);
  assert.equal(store.study()?.records["Q1"]?.lastResult, "correct");

  controller.dispatchView({ type: "set-mode", mode: "settings" });
  assert.deepEqual(events.slice(-2), ["leave:practice", "render:settings-title"]);

  controller.dispatchView({ type: "set-mode", mode: "parked" });
  assert.deepEqual(events.slice(-2), ["leave:settings", "render:parked-title"]);

  controller.dispatchView({ type: "set-mode", mode: "history" });
  events.length = 0;
  controller.dispatchView({ type: "open-settings" });
  assert.deepEqual(events, ["leave:history", "render:none"]);
  assert.equal(store.study()?.mode, "settings");

  const profileKey = keys.profile("dev-1", testBank.id).progress;
  local.write(profileKey, JSON.stringify({ records: {}, bankRevision: "other-revision", questionSignatures: {} }));
  events.length = 0;
  controller.dispatch({ type: "answer", selected: 0 });
  assert.equal(store.isStale(), true);
  assert.deepEqual(events, ["stale", "render:none"]);

  events.length = 0;
  controller.dispatchView({ type: "set-mode", mode: "practice" });
  assert.equal(store.study()?.mode, "settings");
  assert.deepEqual(events, []);
});

test("an answer racing a new sampling setting redraws the card before grading", () => {
  const variants: Variants = new Map([
    ["Q1", [{ id: "v2", stem: "Choose two", options: ["One", "Two", "Three", "Four"], answer: 1, explanation: "Two" }]]
  ]);
  const { local, keys, store, studySession, controller, events } = makeController(variants);
  studySession.edit(study => {
    study.records["Q1"] = { recallAttempts: 1, recallCorrect: 1 };
  });
  controller.refreshStudy();
  events.length = 0;
  local.write(
    keys.profile("dev-1", testBank.id).samples,
    JSON.stringify({ sampling: { enabled: false, updatedAt: 500 } })
  );

  controller.dispatch({ type: "answer", selected: 1 });
  assert.deepEqual(events, ["render:none"]);
  assert.equal(store.study()?.records["Q1"]?.recallAttempts, 1);

  controller.dispatch({ type: "answer", selected: 0 });
  assert.deepEqual(events, ["render:none", "render:feedback-title", "sync"]);
  assert.equal(store.study()?.records["Q1"]?.lastResult, "correct");
});

test("a feedback drawing error cannot interrupt a completed answer's save or sync", async () => {
  const { local, keys, controller, events } = makeController(noVariants, (_frame, focus) => {
    if (focus === "feedback-title") throw new Error("Cannot render feedback");
  });
  controller.refreshStudy();
  assert.throws(() => {
    controller.dispatch({ type: "answer", selected: 0 });
  }, /Cannot render feedback/);
  await settle();
  assert.match(local.items.get(keys.profile("dev-1", testBank.id).progress) ?? "", /"lastResult":"correct"/);
  assert.equal(events.at(-1), "sync");
});

test("study controller closes parked view when another tab unparked the open card before an action", () => {
  const { local, keys, store, studySession, controller, events } = makeController();
  const study = store.study();
  const bank = store.bank();
  assert.ok(study && bank);
  studySession.edit(editable => {
    editable.mode = "parked";
    editable.records["Q1"] = { parked: true, syncParkedAt: 100 };
    editable.sessions["parked"] = { items: [{ id: "Q1", retry: false }], index: 0, selected: null, feedback: null };
  });

  const profileKey = keys.profile("dev-1", testBank.id).progress;
  local.write(
    profileKey,
    JSON.stringify({
      records: { Q1: { parked: false, syncParkedAt: 500 } },
      reviewSettings: study.reviewSettings,
      questionSignatures: bank.signatures,
      bankRevision: bank.revision
    })
  );
  events.length = 0;
  controller.dispatch({ type: "answer", selected: 0 });
  assert.deepEqual(events, ["render:parked-title"]);
  assert.equal(store.study()?.sessions["parked"], undefined);
});
