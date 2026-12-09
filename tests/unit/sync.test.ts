import assert from "node:assert/strict";
import { test } from "node:test";
import { noVariants } from "../../src/client/core/bank.ts";
import type { Bank } from "../../src/client/core/types.ts";
import type { Http, HttpRequest } from "../../src/client/state/ports.ts";
import { createProgressStore } from "../../src/client/state/progress-store.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import { createSyncClient, hasSyncedCopy, syncStatusMessage, type SyncStatus } from "../../src/client/state/sync.ts";
import { err, ok } from "../../src/shared/decode.ts";
import { currentBank, currentProgressVersion, maxProgressBodyBytes } from "../../src/shared/progress.ts";
import { course, indexOf, memoryStorage, testBank, testPreferences } from "./fakes.ts";

const deviceKey = "b".repeat(64);
const signature = (id: string) => indexOf().signatures[id] ?? "";

interface Reply {
  readonly status: number;
  readonly body?: unknown;
}

/** A progress service that answers each request with the next scripted reply. */
function scriptedService(replies: Reply[]) {
  const requests: { url: string; request: HttpRequest; body: unknown }[] = [];
  const http: Http = {
    send(url, request = {}) {
      requests.push({ url, request, body: request.body === undefined ? undefined : JSON.parse(request.body) });
      const reply = replies.shift();
      if (!reply) return Promise.resolve(err({ message: "Failed to fetch" }));
      return Promise.resolve(
        ok({
          ok: reply.status >= 200 && reply.status < 300,
          status: reply.status,
          json: () => Promise.resolve(ok(reply.body))
        })
      );
    }
  };
  return { http, requests };
}

function setup(replies: Reply[], bank: Bank = testBank) {
  const { storage } = memoryStorage();
  const preferences = testPreferences(storage, deviceKey);
  const { store, studySession } = createProgressStore({
    storage,
    keys: storageKeys("unit", testBank.id),
    device: { key: () => deviceKey },
    course,
    preferences,
    clock: { now: () => 1_000 },
    storedCustomBank: () => null,
    report: error => {
      throw error;
    },
    hooks: { bankConfigured: () => undefined, staleTab: () => undefined, storageSaved: () => undefined }
  });
  store.configure({ bank, custom: bank !== testBank, variants: noVariants });
  const service = scriptedService(replies);
  const statuses: SyncStatus[] = [];
  let merged = 0;
  const sync = createSyncClient({
    http: service.http,
    courseBankId: testBank.id,
    preferences,
    device: { key: () => deviceKey },
    store,
    pageUrl: () => "https://study.example/",
    hooks: {
      status: status => statuses.push(status),
      progressMerged: () => {
        merged += 1;
      }
    }
  });
  studySession.edit(study => {
    study.records["Q1"] = { recallAttempts: 1, syncReviewedAt: 900, lastResult: "correct" };
  });
  return { store, studySession, preferences, sync, statuses, requests: service.requests, merges: () => merged };
}

const remoteQ2 = { Q2: { signature: signature("Q2"), record: { recallAttempts: 4, syncReviewedAt: 500 } } };

test("a 409 reads again, merges the other device's records and uploads both", async () => {
  const { store, sync, statuses, requests, merges } = setup([
    { status: 200, body: { revision: 3, records: {} } },
    { status: 409 },
    { status: 200, body: { revision: 4, records: remoteQ2 } },
    { status: 200, body: { revision: 5 } }
  ]);
  await sync.run();
  assert.deepEqual(
    requests.map(({ request }) => request.method),
    ["GET", "PUT", "GET", "PUT"]
  );
  const upload = requests[3]?.body as { revision: number; records: Record<string, unknown> };
  assert.equal(upload.revision, 4);
  assert.deepEqual(Object.keys(upload.records).sort(), ["Q1", "Q2"]);
  assert.deepEqual(store.study()?.records["Q2"], { recallAttempts: 4, syncReviewedAt: 500 });
  assert.equal(merges(), 1);
  assert.deepEqual(statuses.at(-1), { kind: "synced" });
});

test("settings edits on two devices merge by field after a conflict", async () => {
  const remote = {
    preferences: { theme: { value: "dark", updatedAt: 2_000 }, includeHistorical: { value: true, updatedAt: 800 } }
  };
  const { preferences, sync, requests, statuses } = setup([
    { status: 200, body: { revision: 3, records: {} } },
    { status: 409 },
    { status: 200, body: { revision: 4, records: {}, ...remote } },
    { status: 200, body: { revision: 5 } }
  ]);
  preferences.set("includeHistorical", false);
  await sync.run();
  assert.equal(preferences.get("theme"), "dark");
  assert.equal(preferences.get("includeHistorical"), false);
  assert.deepEqual(requests[3]?.body, {
    revision: 4,
    records: {
      Q1: { signature: signature("Q1"), record: { recallAttempts: 1, syncReviewedAt: 900, lastResult: "correct" } }
    },
    preferences: { includeHistorical: { value: false, updatedAt: 1_000 }, theme: remote.preferences.theme }
  });
  assert.deepEqual(statuses.at(-1), { kind: "synced" });
});

test("a 410 on the upload asks for a reload and keeps the progress on this device", async () => {
  const { store, sync, statuses } = setup([{ status: 200, body: { revision: 0, records: {} } }, { status: 410 }]);
  await sync.run();
  assert.deepEqual(statuses, [{ kind: "syncing" }, { kind: "reload-required", request: "PUT" }]);
  assert.ok(store.study()?.records["Q1"]);
});

test("a 410 on read or write asks for a reload, and 401/403 and bad responses get distinct messages", async () => {
  const gone = setup([{ status: 410 }]);
  await gone.sync.run();
  assert.deepEqual(gone.statuses.at(-1), { kind: "reload-required", request: "GET" });
  assert.equal(
    syncStatusMessage({ kind: "reload-required", request: "GET" }),
    syncStatusMessage({ kind: "reload-required", request: "PUT" })
  );
  assert.match(syncStatusMessage({ kind: "reload-required", request: "GET" }), /Reload to sync/);

  const unauthorizedGet = setup([{ status: 401 }]);
  await unauthorizedGet.sync.run();
  assert.deepEqual(unauthorizedGet.statuses.at(-1), { kind: "failed", reason: "unauthorized" });

  const forbiddenPut = setup([{ status: 200, body: { revision: 0, records: {} } }, { status: 403 }]);
  await forbiddenPut.sync.run();
  assert.deepEqual(forbiddenPut.statuses.at(-1), { kind: "failed", reason: "unauthorized" });
  assert.match(syncStatusMessage({ kind: "failed", reason: "unauthorized" }), /rejected for this resume link/);

  const down = setup([]);
  await down.sync.run();
  assert.deepEqual(down.statuses.at(-1), { kind: "failed", reason: "offline" });
  assert.match(syncStatusMessage({ kind: "failed", reason: "offline" }), /retry when you return/);

  const broken = setup([{ status: 200, body: { revision: "1", records: {} } }]);
  await broken.sync.run();
  assert.deepEqual(broken.statuses.at(-1), { kind: "failed", reason: "invalid-response" });
  assert.match(syncStatusMessage({ kind: "failed", reason: "invalid-response" }), /unexpected response/);
  assert.match(syncStatusMessage({ kind: "failed", reason: "rejected" }), /could not upload/);
});

test("fetchRemote retrieves remote progress and hasSyncedCopy distinguishes empty from populated server copies", async () => {
  const fetched = setup([
    { status: 200, body: { revision: 0, records: {} } },
    { status: 200, body: { revision: 2, records: remoteQ2 } }
  ]);
  const emptyRemote = await fetched.sync.fetchRemote();
  assert.ok(emptyRemote.ok);
  assert.equal(hasSyncedCopy(emptyRemote.value), false);
  const populatedRemote = await fetched.sync.fetchRemote();
  assert.ok(populatedRemote.ok);
  assert.equal(hasSyncedCopy(populatedRemote.value), true);
});

test("nothing is uploaded when the service already holds the merged records and settings", async () => {
  const remoteSettings = { mode: "fixed" as const, days: 4, retry: false, updatedAt: 500 };
  const { store, studySession, sync, requests, statuses } = setup([
    { status: 200, body: { revision: 1, records: {}, reviewSettings: remoteSettings } }
  ]);
  studySession.edit(study => {
    study.records = {};
  });
  await sync.run();
  assert.deepEqual(
    requests.map(({ request }) => request.method),
    ["GET"]
  );
  assert.deepEqual(store.study()?.reviewSettings, remoteSettings);
  assert.deepEqual(statuses.at(-1), { kind: "synced" });
});

test("uploads review settings separately from question records", async () => {
  const { store, sync, requests } = setup([
    {
      status: 200,
      body: {
        revision: 1,
        records: {}
      }
    },
    { status: 200, body: { revision: 2, records: {} } }
  ]);
  assert.equal(store.saveReviewSettings({ mode: "fixed", days: 6, retry: true }), "saved");
  await sync.run();
  const upload = requests[1]?.body as {
    revision: number;
    records: Record<string, unknown>;
    reviewSettings?: { mode: string; days: number };
  };
  assert.deepEqual(Object.keys(upload.records), ["Q1"]);
  assert.ok(upload.reviewSettings);
  assert.equal(upload.reviewSettings.mode, "fixed");
  assert.equal(upload.reviewSettings.days, 6);
});

test("the request names the active bank independently of the app release", async () => {
  const { sync, requests } = setup([
    { status: 200, body: { revision: 0, records: {} } },
    { status: 200, body: {} }
  ]);
  await sync.run();
  const [read] = requests;
  assert.ok(read);
  const url = new URL(read.url);
  assert.equal(url.origin + url.pathname, "https://study.example/api/progress");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    bank: testBank.id,
    bankRevision: currentBank.revision,
    progressVersion: currentProgressVersion
  });
  assert.deepEqual(read.request.headers, { Authorization: `Bearer ${deviceKey}`, "Content-Type": "application/json" });

  const customBank: Bank = { ...testBank, id: "custom-bank", revision: "custom-rev-42" };
  const custom = setup(
    [
      { status: 200, body: { revision: 0, records: {} } },
      { status: 200, body: {} }
    ],
    customBank
  );
  await custom.sync.run();
  const customUrl = new URL(custom.requests[0]?.url ?? "");
  assert.deepEqual(Object.fromEntries(customUrl.searchParams), {
    bank: "custom-bank",
    bankRevision: currentBank.revision,
    progressVersion: currentProgressVersion
  });
});

test("a custom bank syncs profile preferences through the course bank without changing its records", async () => {
  const courseDoc = {
    revision: 5,
    records: remoteQ2,
    preferences: { includeHistorical: { value: true, updatedAt: 2_000 } }
  };
  const { preferences, store, sync, requests } = setup(
    [
      { status: 200, body: { revision: 0, records: {} } },
      { status: 200, body: { revision: 1 } },
      { status: 200, body: courseDoc },
      { status: 200, body: { revision: 6 } }
    ],
    { ...testBank, id: "custom-bank" }
  );
  preferences.set("theme", "dark");
  await sync.run();
  assert.equal(preferences.get("includeHistorical"), true);
  assert.equal(store.study()?.records["Q2"], undefined);
  assert.equal(new URL(requests[3]?.url ?? "").searchParams.get("bank"), testBank.id);
  assert.deepEqual(requests[3]?.body, {
    ...courseDoc,
    preferences: { ...courseDoc.preferences, theme: { value: "dark", updatedAt: 1_000 } }
  });
  assert.ok(!JSON.stringify(requests[1]?.body).includes("preferences"));
});

for (const { replies, reason } of [
  { replies: [{ status: 200, body: { revision: 0, records: {} } }, { status: 413 }], reason: "rejected" },
  { replies: [{ status: 503 }], reason: "unavailable" }
]) {
  test(`settings still sync when the custom bank reports ${reason}`, async () => {
    const { preferences, sync, requests, statuses } = setup(
      [...replies, { status: 200, body: { revision: 0, records: {} } }, { status: 200, body: { revision: 1 } }],
      { ...testBank, id: "custom-bank" }
    );
    preferences.set("theme", "dark");
    await sync.run();
    const upload = requests.at(-1);
    assert.equal(new URL(upload?.url ?? "").searchParams.get("bank"), testBank.id);
    assert.deepEqual(upload?.body, {
      revision: 0,
      records: {},
      preferences: { theme: { value: "dark", updatedAt: 1_000 } }
    });
    assert.deepEqual(statuses.at(-1), { kind: "failed", reason });
  });
}

test("an upload keeps the Study records and leaves out the oldest exams beyond the body limit", async () => {
  const { store, sync, requests } = setup([
    { status: 200, body: { revision: 1, records: {} } },
    { status: 200, body: { revision: 2 } }
  ]);
  const items = Array.from({ length: 60 }, (_, index) => ({
    id: `Q${"x".repeat(250)}${String(index)}`,
    signature: "s".repeat(1000),
    sample: 0,
    optionOrder: [0, 1],
    selected: 0,
    correct: true
  }));
  for (let index = 0; index < 20; index += 1) {
    store.recordExam({
      id: `exam-${String(index)}`,
      label: "Exam",
      completedAt: index + 1,
      durationSec: 900,
      elapsedSec: 60,
      items
    });
  }
  await sync.run();
  const upload = requests[1]?.request.body ?? "";
  assert.ok(new TextEncoder().encode(upload).length <= maxProgressBodyBytes);
  const body = JSON.parse(upload) as { records: Record<string, unknown>; exams: { id: string }[] };
  assert.deepEqual(Object.keys(body.records), ["Q1"]);
  assert.ok(body.exams.length > 0 && body.exams.length < 20);
  assert.equal(body.exams[0]?.id, "exam-19");
});
