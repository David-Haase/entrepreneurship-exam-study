import assert from "node:assert/strict";
import { test } from "node:test";
import { noVariants } from "../../src/client/core/bank.ts";
import { createProgressStore } from "../../src/client/state/progress-store.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import { course, indexOf, memoryStorage, settle, testBank } from "./fakes.ts";

const deviceKey = "a".repeat(64);
const keys = storageKeys("unit", testBank.id);
const profile = keys.profile(deviceKey, testBank.id);

function setup() {
  const { local, session, storage } = memoryStorage();
  const events: string[] = [];
  const store = createProgressStore({
    storage,
    keys,
    device: { key: () => deviceKey },
    course,
    clock: { now: () => 1_000 },
    storedCustomBank: () => null,
    report: error => {
      throw error;
    },
    hooks: {
      bankConfigured: () => events.push("configured"),
      staleTab: () => events.push("stale"),
      storageSaved: saved => events.push(saved ? "saved" : "not saved"),
      corruptStorage: () => events.push("corrupt")
    }
  });
  const configure = () => {
    store.configure({ bank: testBank, custom: false, variants: noVariants });
  };
  return { local, session, store, events, configure };
}

const signature = (id: string) => indexOf().signatures[id] ?? "";

/** What main.js does after an answer: change the study state in place, then save. */
function record(store: ReturnType<typeof setup>["store"], id: string, value: Record<string, number>) {
  const study = store.study();
  assert.ok(study);
  study.records[id] = value;
  store.save();
}

test("a save writes the progress document in its contract key order", async () => {
  const { local, store, configure } = setup();
  configure();
  record(store, "Q1", { recallAttempts: 1 });
  await settle();
  const text = local.items.get(profile.progress) ?? "";
  assert.deepEqual(Object.keys(JSON.parse(text) as object), [
    "records",
    "reviewSettings",
    "questionSignatures",
    "bankRevision"
  ]);
  assert.equal(store.persistStatus(), "ok");
});

test("progress that cannot be read is never overwritten and keeps the study state sealed", async () => {
  const { local, store, events, configure } = setup();
  local.items.set(profile.progress, "{ broken");
  configure();
  assert.equal(Object.isSealed(store.study()), true);
  record(store, "Q1", { recallAttempts: 1 });
  await settle();
  assert.equal(local.items.get(profile.progress), "{ broken");
  assert.equal(store.persistStatus(), "corrupt-storage");
  assert.deepEqual(events, ["corrupt", "configured", "saved"]);
});

test("a save first merges what another tab stored, so neither tab's answer is lost", async () => {
  const { local, store, configure } = setup();
  configure();
  store.save();
  await settle();
  const stored = JSON.parse(local.items.get(profile.progress) ?? "{}") as { records: Record<string, unknown> };
  stored.records["Q2"] = { recallAttempts: 3, syncReviewedAt: 50 };
  local.items.set(profile.progress, JSON.stringify(stored));
  record(store, "Q1", { recallAttempts: 1, syncReviewedAt: 60 });
  await settle();
  const saved = JSON.parse(local.items.get(profile.progress) ?? "{}") as { records: Record<string, unknown> };
  assert.deepEqual(Object.keys(saved.records).sort(), ["Q1", "Q2"]);
});

test("another tab's other bank revision stops this tab from saving", async () => {
  const { local, store, events, configure } = setup();
  configure();
  store.save();
  await settle();
  const foreign = JSON.stringify({ records: {}, questionSignatures: {}, bankRevision: "another-revision" });
  local.items.set(profile.progress, foreign);
  assert.equal(store.reconcile(), "stale");
  assert.equal(store.isStale(), true);
  record(store, "Q1", { recallAttempts: 1 });
  await settle();
  assert.equal(local.items.get(profile.progress), foreign);
  assert.equal(events.at(-1), "stale");
});

test("a reload keeps progress whose save was still waiting for the lock", () => {
  const { session, store, configure } = setup();
  const pending = {
    records: { Q3: { recallAttempts: 2, lastResult: "correct" } },
    reviewSettings: { mode: "growing", days: 21, retry: true, updatedAt: 0 },
    questionSignatures: { Q3: signature("Q3") },
    bankRevision: indexOf().revision
  };
  session.items.set(profile.pending, JSON.stringify(pending));
  configure();
  assert.deepEqual(store.study()?.records["Q3"], { recallAttempts: 2, lastResult: "correct" });
});

test("unreadable storage reports the failed save and keeps the progress in memory", async () => {
  const { local, store, events, configure } = setup();
  configure();
  local.failing = true;
  record(store, "Q1", { recallAttempts: 1 });
  await settle();
  assert.equal(store.persistStatus(), "storage-unavailable");
  assert.equal(events.at(-1), "not saved");
  assert.deepEqual(store.study()?.records["Q1"], { recallAttempts: 1 });
});
