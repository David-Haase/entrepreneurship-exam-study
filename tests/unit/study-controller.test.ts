import assert from "node:assert/strict";
import { test } from "node:test";
import { noVariants } from "../../src/client/core/bank.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { createProgressStore } from "../../src/client/state/progress-store.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import { createStudyController } from "../../src/client/state/study-controller.ts";
import { course, memoryStorage, sampleCourseLabels, testBank } from "./fakes.ts";

const sampleCourse: CourseLabels = sampleCourseLabels;

function makeController() {
  const { local, storage } = memoryStorage();
  const keys = storageKeys("unit", testBank.id);
  const events: string[] = [];
  const store = createProgressStore({
    storage,
    keys,
    device: { key: () => "dev-1" },
    course,
    clock: { now: () => 10_000 },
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
  store.configure({ bank: testBank, custom: false, variants: noVariants });
  const controller = createStudyController({
    store,
    sync: { queue: () => events.push("sync") },
    questionOrder: () => "slide",
    course: sampleCourse,
    clock: { now: () => 10_000, date: () => new Date(2026, 11, 1, 10, 0), preciseNow: () => 10_000.5 },
    random: () => 0.1,
    writerId: "tab-1",
    hooks: {
      render: focus => events.push(`render:${focus ?? "none"}`),
      announce: message => events.push(`announce:${message}`),
      closeParked: focusId => events.push(`closeParked:${focusId ?? "none"}`),
      leaveScreen: mode => events.push(`leave:${mode}`)
    }
  });
  return { local, keys, store, controller, events };
}

test("study controller dispatches study and view actions, coordinates sync/render/leave, and blocks on stale revision", () => {
  const { local, keys, store, controller, events } = makeController();

  controller.dispatch({ type: "answer", selected: 0 });
  assert.deepEqual(events.slice(1), ["render:feedback-title", "sync"]);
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

test("study controller closes parked view when another tab unparked the open card before an action", () => {
  const { local, keys, store, controller, events } = makeController();
  const study = store.study();
  const bank = store.bank();
  assert.ok(study && bank);
  study.mode = "parked";
  study.records["Q1"] = { parked: true, syncParkedAt: 100 };
  study.sessions["parked"] = { items: [{ id: "Q1", retry: false }], index: 0, selected: null, feedback: null };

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
  assert.deepEqual(events, ["closeParked:none"]);
});
