import assert from "node:assert/strict";
import test from "node:test";
import retired from "../../content/courses/tum-entrepreneurship/retired-questions.json" with { type: "json" };
import { createInProcessTransport, createLocalProgressApi } from "../../src/server/progress/local.ts";
import { createMemoryProgressStore } from "../../src/server/progress/memory-store.ts";
import { createProgressProxy, type ProgressTransport, type UpstreamRequest } from "../../src/server/progress/proxy.ts";
import type { ProgressDocument } from "../../src/shared/progress.ts";
import {
  bankId,
  bankRevision,
  entryOf,
  newKey,
  oversizedBody,
  readProgress,
  sha256,
  storedProfile,
  studyClient
} from "./support.ts";

const signal = new AbortController().signal;
const retiredId = retired.retiredQuestionIds[0] ?? assert.fail("expected a retired question");
const [revisedId, revisedSignature] =
  Object.entries(retired.revisedQuestionSignatures)[0] ?? assert.fail("expected a revised question");

function setup() {
  const store = createMemoryProgressStore();
  const key = newKey();
  const profile = storedProfile(key);
  const api = createProgressProxy(createInProcessTransport(store));
  return { store, key, profile, api, sync: studyClient(api, key) };
}

function editRecord(progress: ProgressDocument, id: string, change: (record: Record<string, unknown>) => void) {
  change(entryOf(progress, id).record);
  return progress;
}

test("legacy Netlify clients save progress without dropping recall history or activity", async () => {
  const { sync } = setup();
  const analytics = { everIncorrect: true, firstRecallByDay: { "2026-12-02": [1796217600000, false] } };
  const activityByDay = { "2026-12-02": { "device-1": "new", "device-2": "retry" } };
  const entry = { signature: "question-v1", record: { recallAttempts: 1, ...analytics, activityByDay } };
  const id = "W23-24";
  assert.equal((await sync("4", { revision: 0, records: { [id]: entry } })).status, 200);
  const legacy = await readProgress(await sync("2"));
  assert.deepEqual(entryOf(legacy, id).record, { recallAttempts: 1 });
  entryOf(legacy, id).record.recallAttempts = 2;
  assert.equal((await sync("2", legacy)).status, 200);
  assert.equal((await sync("2", legacy)).status, 409);
  const recallClient = await readProgress(await sync("3"));
  assert.deepEqual(entryOf(recallClient, id).record, { recallAttempts: 2, ...analytics });
  entryOf(recallClient, id).record.recallAttempts = 3;
  assert.equal((await sync("3", recallClient)).status, 200);
  assert.deepEqual(entryOf(await readProgress(await sync("4")), id).record, {
    recallAttempts: 3,
    ...analytics,
    activityByDay
  });
});

test("scenario settings and per-card practice counts survive older clients", async () => {
  const { sync } = setup();
  const id = "W23-24";
  const scenarioId = "@study/scenario-samples";
  const scenario = {
    signature: "study-scenario-samples/v1",
    record: { sampling: { enabled: false, updatedAt: 123 }, examSamples: { enabled: true, updatedAt: 124 } }
  };
  const entry = { signature: "question-v1", record: { recallAttempts: 3, parked: true } };
  const seeded = { [id]: entry, S24: { signature: "other-v1", record: { due: "2026-12-10" } }, [scenarioId]: scenario };
  assert.equal((await sync("5", { revision: 0, records: seeded })).status, 200);
  for (const version of ["2", "3", "4"]) {
    const snapshot = await readProgress(await sync(version));
    delete snapshot.records["@study/scenario-samples"];
    editRecord(snapshot, id, record => (record.recallAttempts = Number(record.recallAttempts) + 1));
    assert.equal((await sync(version, snapshot)).status, 200);
    assert.equal((await sync(version, snapshot)).status, 409);
  }
  const current = await readProgress(await sync("5"));
  assert.deepEqual(current.records, { ...seeded, [id]: { ...entry, record: { recallAttempts: 6, parked: true } } });
  entryOf(current, scenarioId).record.examSamples = { enabled: false, updatedAt: 125 };
  assert.equal((await sync("5", current)).status, 200);
  assert.deepEqual((await readProgress(await sync("5"))).records, current.records);

  const withCounts = await readProgress(await sync("6"));
  entryOf(withCounts, id).record.practiceCount = 8;
  assert.equal((await sync("6", withCounts)).status, 200);
  const previousClient = editRecord(await readProgress(await sync("5")), id, record => {
    delete record.practiceCount;
    record.recallAttempts = Number(record.recallAttempts) + 1;
    record.activityByDay = { "2026-12-03": { attempt1: "recall", attempt2: "retry" } };
  });
  assert.equal((await sync("5", previousClient)).status, 200);
  assert.equal((await sync("5", previousClient)).status, 409);
  const final = await readProgress(await sync("6"));
  assert.equal(entryOf(final, id).record.practiceCount, 10);
  assert.equal(entryOf(final, id).record.recallAttempts, 7);
  assert.deepEqual(final.records[scenarioId], current.records[scenarioId]);
});

test("prunes retired and outdated revised questions from the main bank only", async () => {
  const { store, profile, key, api, sync } = setup();
  const records = {
    [retiredId]: { signature: "v1", record: { recallAttempts: 1 } },
    [revisedId]: { signature: "outdated", record: { recallAttempts: 2 } },
    "W23-24": { signature: "v1", record: { recallAttempts: 3 } }
  };
  for (const bank of [bankId, "Other Bank"]) {
    assert.equal(await store.write(profile, bank, 0, JSON.stringify(records), signal), true);
  }
  const pruned = { "W23-24": records["W23-24"] };
  assert.deepEqual(await readProgress(await sync("6")), { revision: 2, records: pruned });
  assert.deepEqual(await store.read(profile, bankId, signal), { revision: 2, records: pruned });
  assert.deepEqual(await readProgress(await studyClient(api, key, "Other Bank")("6")), { revision: 1, records });

  const current = { [revisedId]: { signature: revisedSignature, record: { recallAttempts: 4 } } };
  const saved = await readProgress(await sync("6", { revision: 2, records: { ...records, ...current } }));
  assert.deepEqual(saved, { revision: 3, records: { ...current, "W23-24": records["W23-24"] } });
  assert.deepEqual(await store.read(profile, bankId, signal), saved);
});

test("retries the cleanup after concurrent saves and gives up after three conflicts", async () => {
  for (const [conflicts, status] of [
    [1, 200],
    [2, 200],
    [3, 503]
  ] as const) {
    const store = createMemoryProgressStore();
    const key = newKey();
    const profile = storedProfile(key);
    const obsolete = JSON.stringify({ [retiredId]: { signature: "v1", record: {} } });
    assert.equal(await store.write(profile, bankId, 0, obsolete, signal), true);
    const direct = createInProcessTransport(store);
    let remaining = conflicts;
    const transport: ProgressTransport = {
      async connect() {
        const upstream = await direct.connect();
        return async request => {
          if (request.method === "PUT" && remaining-- > 0) {
            const revision = (await store.read(profile, bankId, signal))?.revision ?? 0;
            assert.equal(await store.write(profile, bankId, revision, obsolete, signal), true);
          }
          return upstream(request);
        };
      }
    };
    const response = await studyClient(createProgressProxy(transport), key)("6");
    assert.equal(response.status, status);
    if (status === 200) assert.deepEqual(await response.json(), { revision: conflicts + 2, records: {} });
    else assert.deepEqual(await response.json(), { error: "progress_unavailable" });
  }
});

test("rejects outdated or malformed requests before contacting the upstream", async () => {
  let connections = 0;
  const api = createProgressProxy({
    connect: () => {
      connections += 1;
      return Promise.reject(new Error("unreachable"));
    }
  });
  const key = newKey();
  const url = (query: Record<string, string>) =>
    `https://study.example/api/progress?${new URLSearchParams({ bank: bankId, generation: "2", bankRevision, progressVersion: "6", ...query }).toString()}`;
  const send = (query: Record<string, string>, init: RequestInit = {}) =>
    api(new Request(url(query), { headers: { Authorization: `Bearer ${key}` }, ...init }));

  const wrongMethod = await send({}, { method: "DELETE" });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("Allow"), "GET, PUT");
  for (const authorization of ["", `Basic ${key}`, `Bearer ${key.slice(1)}`]) {
    const unauthorized = await send({}, { headers: { Authorization: authorization } });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("WWW-Authenticate"), "Bearer");
    assert.deepEqual(await unauthorized.json(), { error: "invalid_sync_key" });
  }
  for (const generation of ["1", ""]) {
    const reset = await send({ generation });
    assert.equal(reset.status, 410);
    assert.deepEqual(await reset.json(), { error: "reload_after_progress_reset" });
  }
  const outdatedClients: Record<string, string>[] = [
    { bankRevision: "outdated" },
    { progressVersion: "7" },
    { progressVersion: "" }
  ];
  for (const query of outdatedClients) {
    const outdated = await send(query, { method: "PUT", body: "{}" });
    assert.equal(outdated.status, 410);
    assert.equal(outdated.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await outdated.json(), { error: "reload_after_bank_update" });
  }
  const oversized = await send({}, { method: "PUT", body: oversizedBody(), duplex: "half" });
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: "progress_too_large" });
  assert.equal(connections, 0);

  for (const init of [{}, { method: "PUT", body: "{}" }]) {
    const unavailable = await send({ bank: "Other Bank", bankRevision: "outdated" }, init);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { error: "progress_unavailable" });
  }
  assert.equal(connections, 2);
});

test("forwards only the bank under a derived key and relays a safe subset of the answer", async () => {
  const requests: UpstreamRequest[] = [];
  let answer = () => Response.json({ error: "progress_unavailable" }, { status: 503 });
  const api = createProgressProxy({
    connect: () =>
      Promise.resolve(request => {
        requests.push(request);
        return Promise.resolve(answer());
      })
  });
  const key = newKey();
  const url = `https://study.example/api/progress?bank=a&bank=b&generation=2&progressVersion=6&ignored=1`;
  answer = () =>
    Response.json(
      { error: "progress_unavailable" },
      { status: 503, headers: { "Retry-After": "30", "Set-Cookie": "session=1", "X-Upstream": "lambda" } }
    );
  const body = new TextEncoder().encode("x");
  const relayed = await api(new Request(url, { method: "PUT", headers: { Authorization: `bearer ${key}` }, body }));
  assert.equal(relayed.status, 503);
  assert.deepEqual(Object.fromEntries(relayed.headers), {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "referrer-policy": "no-referrer",
    "retry-after": "30",
    "x-content-type-options": "nosniff"
  });
  const [forwarded] = requests;
  assert.ok(forwarded);
  assert.equal(forwarded.method, "PUT");
  assert.equal(forwarded.query, "bank=a&bank=b");
  assert.deepEqual(forwarded.headers, {
    Authorization: `Bearer ${sha256(`study-progress-v2:${key}`)}`,
    "Content-Type": "application/json"
  });
  assert.equal(new TextDecoder().decode(forwarded.body), "x");

  answer = () => new Response("<html>", { headers: { "Content-Type": "text/html" } });
  const unexpected = await api(new Request(url, { headers: { Authorization: `Bearer ${key}` } }));
  assert.equal(unexpected.status, 503);
  assert.deepEqual(await unexpected.json(), { error: "progress_unavailable" });
});

test("the local progress API stands in for Netlify, Lambda and S3", async () => {
  const api = createLocalProgressApi();
  const sync = studyClient(
    request => api(new Request(request.url.replace("https://study.example", "http://localhost:5173"), request)),
    newKey()
  );
  const records = { "W23-24": { signature: "v1", record: { recallAttempts: 1 } } };
  assert.deepEqual(await readProgress(await sync("6")), { revision: 0, records: {} });
  assert.deepEqual(await readProgress(await sync("6", { revision: 0, records })), { revision: 1, records });
  const conflict = await sync("6", { revision: 0, records: {} });
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "revision_conflict" });
  assert.deepEqual(await readProgress(await sync("6")), { revision: 1, records });
  assert.equal((await studyClient(api, newKey())("6", { revision: 1, records })).status, 409);
});

test("counts a legacy save's activity from own fields only, so __proto__ and constructor days are new", async () => {
  const { sync } = setup();
  const id = "W23-24";
  const activityByDay = { "2026-12-01": { a: "recall" } };
  const stored = { signature: "v1", record: { recallAttempts: 1, practiceCount: 3, activityByDay } };
  assert.equal((await sync("6", { revision: 0, records: { [id]: stored } })).status, 200);
  const previousClient = editRecord(await readProgress(await sync("5")), id, record => {
    delete record.practiceCount;
    // Parsed JSON keeps both names as own keys, as in a client's request body.
    record.activityByDay = JSON.parse(
      '{"2026-12-01":{"a":"recall"},"__proto__":{"toString":"recall"},"constructor":{"name":"retry"}}'
    ) as unknown;
  });
  assert.equal((await sync("5", previousClient)).status, 200);
  assert.equal(entryOf(await readProgress(await sync("6")), id).record.practiceCount, 5);
});

test("counts only the activity a legacy save added to a day it already knew", async () => {
  const { sync } = setup();
  const id = "W23-24";
  const stored = { recallAttempts: 2, practiceCount: 4, activityByDay: { "2026-12-03": { a: "recall" } } };
  assert.equal((await sync("6", { revision: 0, records: { [id]: { signature: "v1", record: stored } } })).status, 200);
  const previousClient = editRecord(await readProgress(await sync("5")), id, record => {
    delete record.practiceCount;
    record.activityByDay = { "2026-12-03": { a: "recall", b: "retry" } };
  });
  assert.equal((await sync("5", previousClient)).status, 200);
  assert.deepEqual(entryOf(await readProgress(await sync("6")), id).record, {
    recallAttempts: 2,
    practiceCount: 5,
    activityByDay: { "2026-12-03": { a: "recall", b: "retry" } }
  });
});

test("marks questions last answered incorrectly as ever incorrect when a version 2 client saves", async () => {
  const { sync } = setup();
  const records = {
    "W23-24": { signature: "v1", record: { recallAttempts: 1, lastResult: "incorrect" } },
    "S24-3": { signature: "v1", record: { recallAttempts: 1, lastResult: "correct" } }
  };
  assert.equal((await sync("6", { revision: 0, records })).status, 200);
  assert.equal((await sync("2", await readProgress(await sync("2")))).status, 200);
  assert.deepEqual((await readProgress(await sync("6"))).records, {
    "W23-24": { signature: "v1", record: { recallAttempts: 1, lastResult: "incorrect", everIncorrect: true } },
    "S24-3": records["S24-3"]
  });
});

test("carries nothing over to a record whose question signature changed", async () => {
  const { sync } = setup();
  const id = "W23-24";
  const record = {
    recallAttempts: 3,
    practiceCount: 3,
    everIncorrect: true,
    firstRecallByDay: { "2026-12-02": [1796217600000, false] },
    activityByDay: { "2026-12-02": { a: "recall" } }
  };
  assert.equal((await sync("6", { revision: 0, records: { [id]: { signature: "v1", record } } })).status, 200);
  const revised = { [id]: { signature: "v2", record: { recallAttempts: 1 } } };
  assert.equal((await sync("2", { revision: 1, records: revised })).status, 200);
  assert.deepEqual(await readProgress(await sync("6")), { revision: 2, records: revised });
});

test("relays a failed read of the stored progress instead of saving a legacy client's progress", async () => {
  const methods: string[] = [];
  const api = createProgressProxy({
    connect: () =>
      Promise.resolve(({ method }) => {
        methods.push(method);
        return Promise.resolve(
          method === "GET"
            ? Response.json({ error: "progress_unavailable" }, { status: 503, headers: { "Retry-After": "7" } })
            : Response.json({ revision: 1, records: {} })
        );
      })
  });
  const response = await studyClient(api, newKey())("5", { revision: 0, records: {} });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Retry-After"), "7");
  assert.deepEqual(await response.json(), { error: "progress_unavailable" });
  assert.deepEqual(methods, ["GET"]);
});

test("prunes the main bank for a legacy client and strips analytics only from the copy it receives", async () => {
  const { store, profile, sync } = setup();
  const record = {
    recallAttempts: 2,
    everIncorrect: true,
    firstRecallByDay: { "2026-12-02": [1796217600000, false] },
    activityByDay: { "2026-12-02": { a: "recall" } }
  };
  const current = { "W23-24": { signature: "v1", record } };
  const records = { [retiredId]: { signature: "v1", record: { recallAttempts: 1 } }, ...current };
  assert.equal(await store.write(profile, bankId, 0, JSON.stringify(records), signal), true);

  assert.deepEqual(await readProgress(await sync("2")), {
    revision: 2,
    records: { "W23-24": { signature: "v1", record: { recallAttempts: 2 } } }
  });
  assert.deepEqual(await store.read(profile, bankId, signal), { revision: 2, records: current });
  const { recallAttempts, everIncorrect, firstRecallByDay } = record;
  assert.deepEqual(await readProgress(await sync("3")), {
    revision: 2,
    records: { "W23-24": { signature: "v1", record: { recallAttempts, everIncorrect, firstRecallByDay } } }
  });
});
