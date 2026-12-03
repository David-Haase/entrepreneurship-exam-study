import assert from "node:assert/strict";
import { test } from "node:test";
import { noVariants } from "../../src/client/core/bank.ts";
import type { Http, HttpRequest } from "../../src/client/state/ports.ts";
import { createProgressStore } from "../../src/client/state/progress-store.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import { createSyncClient, type SyncStatus } from "../../src/client/state/sync.ts";
import { err, ok } from "../../src/shared/decode.ts";
import { course, indexOf, memoryStorage, testBank } from "./fakes.ts";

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

function setup(replies: Reply[]) {
  const { storage } = memoryStorage();
  const store = createProgressStore({
    storage,
    keys: storageKeys("unit", testBank.id),
    device: { key: () => deviceKey },
    course,
    clock: { now: () => 1_000 },
    storedCustomBank: () => null,
    report: error => {
      throw error;
    },
    hooks: { bankConfigured: () => undefined, staleTab: () => undefined, storageSaved: () => undefined }
  });
  store.configure({ bank: testBank, custom: false, variants: noVariants });
  const service = scriptedService(replies);
  const statuses: SyncStatus[] = [];
  let merged = 0;
  const sync = createSyncClient({
    http: service.http,
    device: { key: () => deviceKey },
    store,
    bankRevision: "content-revision",
    pageUrl: () => "https://study.example/",
    hooks: {
      status: status => statuses.push(status),
      progressMerged: () => {
        merged += 1;
      }
    }
  });
  const study = store.study();
  assert.ok(study);
  study.records["Q1"] = { recallAttempts: 1, syncReviewedAt: 900, lastResult: "correct" };
  return { store, sync, statuses, requests: service.requests, merges: () => merged };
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

test("a 410 on the upload asks for a reload and keeps the progress on this device", async () => {
  const { store, sync, statuses } = setup([{ status: 200, body: { revision: 0, records: {} } }, { status: 410 }]);
  await sync.run();
  assert.deepEqual(statuses, [{ kind: "syncing" }, { kind: "reload-required", request: "PUT" }]);
  assert.ok(store.study()?.records["Q1"]);
});

test("a 410 on the read is told apart from an outage", async () => {
  const gone = setup([{ status: 410 }]);
  await gone.sync.run();
  assert.deepEqual(gone.statuses.at(-1), { kind: "reload-required", request: "GET" });
  const down = setup([]);
  await down.sync.run();
  assert.deepEqual(down.statuses.at(-1), { kind: "failed", reason: "offline" });
  const broken = setup([{ status: 200, body: { revision: "1", records: {} } }]);
  await broken.sync.run();
  assert.deepEqual(broken.statuses.at(-1), { kind: "failed", reason: "invalid-response" });
});

test("nothing is uploaded when the service already holds the merged records", async () => {
  const { store, sync, requests, statuses } = setup([{ status: 200, body: { revision: 1, records: {} } }]);
  const study = store.study();
  assert.ok(study);
  study.records = {};
  await sync.run();
  assert.deepEqual(
    requests.map(({ request }) => request.method),
    ["GET"]
  );
  assert.deepEqual(statuses.at(-1), { kind: "synced" });
});

test("the request names the bank, the content revision and the protocol version, with the device key", async () => {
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
    generation: "2",
    bankRevision: "content-revision",
    progressVersion: "6"
  });
  assert.deepEqual(read.request.headers, { Authorization: `Bearer ${deviceKey}`, "Content-Type": "application/json" });
});
