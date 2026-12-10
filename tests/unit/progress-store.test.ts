import assert from "node:assert/strict";
import { test } from "node:test";
import { noVariants } from "../../src/client/core/bank.ts";
import { createProgressStore } from "../../src/client/state/progress-store.ts";
import { classifyStorageChange, storageKeys } from "../../src/client/state/storage-keys.ts";
import { course, indexOf, memoryStorage, settle, testBank, testPreferences } from "./fakes.ts";

const deviceKey = "a".repeat(64);
const keys = storageKeys("unit", testBank.id);
const profile = keys.profile(deviceKey, testBank.id);

function setup() {
  const { local, session, storage } = memoryStorage();
  const events: string[] = [];
  const preferences = testPreferences(storage, deviceKey, keys);
  const { store, studySession } = createProgressStore({
    storage,
    keys,
    device: { key: () => deviceKey },
    course,
    clock: { now: () => 1_000 },
    preferences,
    storedCustomBank: () => null,
    report: error => {
      throw error;
    },
    hooks: {
      bankConfigured: () => events.push("configured"),
      staleTab: () => events.push("stale"),
      storageSaved: saved => events.push(saved ? "saved" : "not saved"),
      corruptStorage: () => events.push("corrupt"),
      corruptStorageCleared: () => events.push("corrupt-cleared")
    }
  });
  const configure = () => {
    store.configure({ bank: testBank, custom: false, variants: noVariants });
  };
  return { local, session, store, studySession, events, configure, preferences };
}

const signature = (id: string) => indexOf().signatures[id] ?? "";

/** Simulates answering a card: update the study state in place, then save. */
function record(studySession: ReturnType<typeof setup>["studySession"], id: string, value: Record<string, number>) {
  studySession.edit(study => {
    study.records[id] = value;
  });
  studySession.save();
}

test("a save writes the progress document in its contract key order", async () => {
  const { local, store, studySession, configure } = setup();
  configure();
  record(studySession, "Q1", { recallAttempts: 1 });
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
  const { local, store, studySession, events, configure } = setup();
  local.items.set(profile.progress, "{ broken");
  configure();
  assert.equal(Object.isSealed(store.study()), true);
  record(studySession, "Q1", { recallAttempts: 1 });
  await settle();
  assert.equal(local.items.get(profile.progress), "{ broken");
  assert.equal(store.persistStatus(), "corrupt-storage");
  assert.deepEqual(events, ["corrupt", "configured", "saved"]);
});

test("a realistic previous-version localStorage payload upgrades cleanly without triggering corrupt-storage", async () => {
  const { local, store, studySession, events, configure } = setup();
  const previousStored = {
    records: {
      Q1: {
        firstSeen: "2026-12-01",
        firstSeenDay: "2026-12-01",
        lastReviewed: "2026-12-02",
        due: "2026-12-06",
        stage: 2,
        recallStreak: 2,
        recallAttempts: 2,
        recallCorrect: 2,
        practiceCount: 2,
        syncReviewedAt: 1_796_200_000_000,
        lastResult: "correct"
      },
      Q2: {
        firstSeen: "2026-12-01",
        firstSeenDay: "2026-12-01",
        stage: 1,
        recallAttempts: 1,
        practiceCount: 1,
        syncReviewedAt: 1_796_100_000_000
      }
    },
    reviewSettings: { mode: "growing", days: 21, retry: true, updatedAt: 0 },
    questionSignatures: { Q1: signature("Q1"), Q2: "outdated-signature" },
    bankRevision: "previous-bank-revision"
  };
  local.items.set(profile.progress, JSON.stringify(previousStored));

  configure();
  assert.equal(store.persistStatus(), "ok");
  assert.equal(events.includes("corrupt"), false);
  assert.deepEqual(store.study()?.records["Q1"], {
    firstSeen: "2026-12-01",
    lastReviewed: "2026-12-02",
    due: "2026-12-06",
    recallStreak: 2,
    recallAttempts: 2,
    recallCorrect: 2,
    practiceCount: 2,
    syncReviewedAt: 1_796_200_000_000,
    lastResult: "correct"
  });
  assert.equal(store.study()?.records["Q2"], undefined);

  studySession.save();
  await settle();
  const upgraded = JSON.parse(local.items.get(profile.progress) ?? "{}") as {
    records: Record<string, Record<string, unknown>>;
    bankRevision: string;
  };
  assert.equal(upgraded.bankRevision, `${indexOf().revision}/progress-v12`);
  assert.equal(upgraded.records["Q1"]?.["firstSeenDay"], undefined);
  assert.equal(upgraded.records["Q1"]?.["stage"], undefined);
  assert.equal(upgraded.records["Q2"], undefined);
});

test("preferences are scoped to a resume link and routed on cross-tab storage events", () => {
  const { storage } = memoryStorage();
  const first = testPreferences(storage, deviceKey, keys);
  const second = testPreferences(storage, deviceKey, keys);
  const different = testPreferences(storage, "b".repeat(64), keys);
  assert.equal(first.get("questionOrder"), "slide");
  first.set("questionOrder", "shuffle");
  second.reconcile();
  assert.equal(second.get("questionOrder"), "shuffle");
  assert.equal(different.get("questionOrder"), "slide");
  assert.deepEqual(classifyStorageChange(keys, keys.profilePreferences(deviceKey), profile, deviceKey), {
    kind: "preferences"
  });
});

test("progress backups round-trip profile preferences, including explicit defaults", () => {
  const first = setup();
  first.configure();
  first.preferences.set("theme", "dark");
  first.preferences.set("includeHistorical", true);
  first.preferences.set("includeHistorical", false);
  const backup = first.store.exportProgress();
  assert.ok(backup);
  assert.deepEqual(backup.preferences?.includeHistorical, { value: false, updatedAt: 1_001 });

  const other = setup();
  other.configure();
  assert.equal(other.store.importProgress(backup).kind, "merged");
  assert.equal(other.preferences.get("theme"), "dark");
  assert.deepEqual(other.store.exportProgress()?.preferences, backup.preferences);
});

test("a save first merges what another tab stored, so neither tab's answer is lost", async () => {
  const { local, studySession, configure } = setup();
  configure();
  studySession.save();
  await settle();
  const stored = JSON.parse(local.items.get(profile.progress) ?? "{}") as { records: Record<string, unknown> };
  stored.records["Q2"] = { recallAttempts: 3, syncReviewedAt: 50 };
  local.items.set(profile.progress, JSON.stringify(stored));
  record(studySession, "Q1", { recallAttempts: 1, syncReviewedAt: 60 });
  await settle();
  const saved = JSON.parse(local.items.get(profile.progress) ?? "{}") as { records: Record<string, unknown> };
  assert.deepEqual(Object.keys(saved.records).sort(), ["Q1", "Q2"]);
});

test("another tab's other bank revision stops this tab from saving", async () => {
  const { local, store, studySession, events, configure } = setup();
  configure();
  studySession.save();
  await settle();
  const foreign = JSON.stringify({ records: {}, questionSignatures: {}, bankRevision: "another-revision" });
  local.items.set(profile.progress, foreign);
  assert.equal(store.reconcile(), "stale");
  assert.equal(store.isStale(), true);
  record(studySession, "Q1", { recallAttempts: 1 });
  await settle();
  assert.equal(local.items.get(profile.progress), foreign);
  assert.equal(events.at(-1), "stale");
});

test("reconciling another tab's progress keeps an unreadable bank blocked", async () => {
  const { local, session, store, studySession, configure } = setup();
  configure();
  store.requireBankRecovery();
  const otherTab = JSON.stringify({ records: {}, questionSignatures: {}, bankRevision: indexOf().revision });
  local.items.set(profile.progress, otherTab);
  assert.equal(store.reconcile(), "stale");
  assert.equal(store.saveReviewSettings({ mode: "fixed", days: 7, retry: false }), "stale");
  assert.equal(store.exportProgress(), null);
  studySession.save();
  await settle();
  assert.equal(local.items.get(profile.progress), otherTab);
  assert.equal(session.items.has(profile.pending), false);

  configure();
  assert.equal(store.isStale(), false);
  assert.equal(store.saveReviewSettings({ mode: "fixed", days: 7, retry: false }), "saved");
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

test("a bank update saves pending answers with matching signatures and resets the old tab view", async () => {
  const { local, session, store, studySession, configure } = setup();
  const pending = {
    records: { Q1: { recallAttempts: 1 }, Q2: { recallAttempts: 2 } },
    questionSignatures: { Q1: signature("Q1"), Q2: "outdated-signature" },
    bankRevision: "previous-bank-revision"
  };
  session.items.set(profile.pending, JSON.stringify(pending));
  session.items.set(profile.progress, JSON.stringify({ mode: "settings", bankRevision: pending.bankRevision }));

  configure();
  assert.deepEqual(store.study()?.records["Q1"], { recallAttempts: 1 });
  assert.equal(store.study()?.records["Q2"], undefined);
  assert.equal(store.study()?.mode, "practice");

  studySession.save();
  await settle();
  const saved = JSON.parse(local.items.get(profile.progress) ?? "{}") as { records: Record<string, unknown> };
  assert.deepEqual(saved.records, { Q1: { recallAttempts: 1 } });
  assert.equal(session.items.has(profile.pending), false);
});

test("unreadable storage reports the failed save and keeps the progress in memory", async () => {
  const { local, store, studySession, events, configure } = setup();
  configure();
  local.failing = true;
  record(studySession, "Q1", { recallAttempts: 1 });
  await settle();
  assert.equal(store.persistStatus(), "storage-unavailable");
  assert.equal(events.at(-1), "not saved");
  assert.deepEqual(store.study()?.records["Q1"], { recallAttempts: 1 });
});

test("sync and review settings persist without preparing or rendering a tab view", async () => {
  const { local, session, store, configure } = setup();
  configure();
  store.mergeRemote({ records: { Q1: { signature: signature("Q1"), record: { recallAttempts: 2 } } } });
  await settle();
  const records = JSON.parse(local.items.get(profile.progress) ?? "{}") as Record<string, unknown>;
  assert.deepEqual(records["records"], { Q1: { recallAttempts: 2 } });

  assert.equal(store.saveReviewSettings({ mode: "fixed", days: 3, retry: false }), "saved");
  await settle();
  const saved = JSON.parse(local.items.get(profile.progress) ?? "{}") as Record<string, unknown>;
  assert.deepEqual(saved["reviewSettings"], { mode: "fixed", days: 3, retry: false, updatedAt: 1_000 });
  assert.equal(session.items.has(profile.progress), false);
  assert.equal(session.items.has(profile.pending), false);
});

test("corrupt local progress stays untouched until user explicitly recovers from synced copy", async () => {
  const synced = setup();
  synced.local.items.set(profile.progress, "{ broken");
  synced.configure();
  assert.equal(synced.store.persistStatus(), "corrupt-storage");
  record(synced.studySession, "Q1", { recallAttempts: 1 });
  await settle();
  assert.equal(synced.local.items.get(profile.progress), "{ broken");

  const recovery = synced.store.beginCorruptRecovery();
  assert.ok(recovery);
  synced.local.failing = true;
  assert.equal(await recovery.replace({ records: {} }), "storage-unavailable");
  assert.equal(synced.store.persistStatus(), "corrupt-storage");
  synced.local.failing = false;

  const remote = {
    records: { Q2: { signature: signature("Q2"), record: { recallAttempts: 3, lastResult: "correct" } } }
  };
  assert.equal(await recovery.replace(remote), "recovered");
  assert.equal(synced.store.persistStatus(), "ok");
  assert.equal(synced.events.at(-1), "corrupt-cleared");
  assert.equal(synced.store.study()?.records["Q1"], undefined);
  assert.deepEqual(synced.store.study()?.records["Q2"], { recallAttempts: 3, lastResult: "correct" });
  assert.notEqual(synced.local.items.get(profile.progress), "{ broken");
});

test("corrupt local progress can be explicitly cleared to start fresh", async () => {
  const fresh = setup();
  fresh.local.items.set(profile.progress, "{ broken");
  fresh.local.items.set(profile.samples, '{"sampling":{"enabled":false,"updatedAt":1}}');
  fresh.configure();
  assert.equal(fresh.store.persistStatus(), "corrupt-storage");
  const recovery = fresh.store.beginCorruptRecovery();
  assert.ok(recovery);
  assert.equal(await recovery.replace(null), "recovered");
  assert.equal(fresh.store.persistStatus(), "ok");
  assert.equal(fresh.local.items.get(profile.progress), undefined);
  assert.equal(fresh.local.items.get(profile.samples), undefined);
  assert.deepEqual(Object.keys(fresh.store.study()?.records ?? {}), []);
  assert.equal(fresh.events.at(-1), "corrupt-cleared");
});

test("a delayed recovery leaves the same bank's progress intact after another tab repairs it", async () => {
  const { local, store, configure, events } = setup();
  local.items.set(profile.progress, "{ broken");
  configure();
  const recovery = store.beginCorruptRecovery();
  assert.ok(recovery);
  const repaired = JSON.stringify({
    records: { Q1: { recallAttempts: 2 } },
    questionSignatures: { Q1: signature("Q1") },
    bankRevision: indexOf().revision
  });
  local.items.set(profile.progress, repaired);

  assert.equal(await recovery.replace({ records: {} }), "changed");
  assert.equal(local.items.get(profile.progress), repaired);
  assert.deepEqual(store.study()?.records["Q1"], { recallAttempts: 2 });
  assert.equal(events.at(-1), "corrupt-cleared");
});
