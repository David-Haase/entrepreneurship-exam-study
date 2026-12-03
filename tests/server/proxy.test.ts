import assert from "node:assert/strict";
import test from "node:test";
import { createInProcessTransport, createLocalProgressApi } from "../../src/server/progress/local.ts";
import { createMemoryProgressStore } from "../../src/server/progress/memory-store.ts";
import { createProgressProxy, type UpstreamRequest } from "../../src/server/progress/proxy.ts";
import { bankId, newKey, oversizedBody, readProgress, sha256, storedProfile, studyClient } from "./support.ts";

const signal = new AbortController().signal;
const records = { "W23-24": { signature: "v1", record: { recallAttempts: 1 } } };

function setup() {
  const store = createMemoryProgressStore();
  const key = newKey();
  const api = createProgressProxy(createInProcessTransport(store));
  return { store, key, profile: storedProfile(key), api };
}

test("reads return the stored progress unchanged to every app version and bank revision", async () => {
  const { store, key, profile, api } = setup();
  const stored = {
    revision: 1,
    records: {
      "G1-10": { signature: "outdated", record: { recallAttempts: 2, practiceCount: 3, lastResult: "incorrect" } },
      "W23-24": {
        signature: "v1",
        record: {
          everIncorrect: true,
          firstRecallByDay: { "2026-12-02": [1796217600000, false] },
          activityByDay: { "2026-12-02": { a: "recall" } }
        }
      },
      "@study/scenario-samples": { signature: "study-scenario-samples/v1", record: { sampling: { enabled: false } } }
    }
  };
  assert.equal(await store.write(profile, bankId, 0, JSON.stringify(stored.records), signal), true);
  const olderApps: Record<string, string>[] = [
    { progressVersion: "2", bankRevision: "outdated" },
    { progressVersion: "7" },
    { generation: "1" }
  ];
  for (const query of olderApps) {
    assert.deepEqual(await readProgress(await studyClient(api, key, query)()), stored);
  }
  assert.deepEqual(await store.read(profile, bankId, signal), stored);
});

test("saves need the current progress version on every bank and the current revision of the main bank", async () => {
  const { store, key, profile, api } = setup();
  const olderApps: Record<string, string>[] = [
    { progressVersion: "5" },
    { progressVersion: "" },
    { bankRevision: "outdated" },
    { bank: "Other Bank", progressVersion: "5" }
  ];
  for (const query of olderApps) {
    const outdated = await studyClient(api, key, query)({ revision: 0, records });
    assert.equal(outdated.status, 410);
    assert.equal(outdated.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await outdated.json(), { error: "reload_after_bank_update" });
  }
  assert.equal(await store.read(profile, bankId, signal), null);
  assert.equal(await store.read(profile, "Other Bank", signal), null);

  const otherBank = studyClient(api, key, { bank: "Other Bank", bankRevision: "outdated" });
  assert.deepEqual(await readProgress(await otherBank({ revision: 0, records })), { revision: 1, records });
  assert.deepEqual(await store.read(profile, "Other Bank", signal), { revision: 1, records });
});

test("rejects malformed requests before contacting the upstream", async () => {
  let connections = 0;
  const api = createProgressProxy({
    connect: () => {
      connections += 1;
      return Promise.reject(new Error("unreachable"));
    }
  });
  const key = newKey();
  // The current app's GET, changed by `init`.
  const send = (init: RequestInit) => studyClient(request => api(new Request(request, init)), key)();

  const wrongMethod = await send({ method: "DELETE" });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("Allow"), "GET, PUT");
  for (const authorization of [
    "",
    `Basic ${key}`,
    `bearer ${key}`,
    `Bearer ${key.slice(1)}`,
    `Bearer ${key.toUpperCase()}`
  ]) {
    const unauthorized = await send({ headers: { Authorization: authorization } });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("WWW-Authenticate"), "Bearer");
    assert.deepEqual(await unauthorized.json(), { error: "invalid_sync_key" });
  }
  const oversized = await send({ method: "PUT", body: oversizedBody(), duplex: "half" });
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: "progress_too_large" });
  assert.equal(connections, 0);

  for (const init of [{}, { method: "PUT", body: "{}" }]) {
    const unavailable = await send(init);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { error: "progress_unavailable" });
  }
  assert.equal(connections, 2);
});

test("forwards only the bank under a derived key and relays a safe subset of the answer", async () => {
  const requests: UpstreamRequest[] = [];
  let answer = () =>
    Response.json(
      { error: "progress_unavailable" },
      { status: 503, headers: { "Retry-After": "30", "Set-Cookie": "session=1", "X-Upstream": "lambda" } }
    );
  const api = createProgressProxy({
    connect: () =>
      Promise.resolve(request => {
        requests.push(request);
        return Promise.resolve(answer());
      })
  });
  const key = newKey();
  const url = `https://study.example/api/progress?bank=a&bank=b&progressVersion=6&ignored=1`;
  const body = new TextEncoder().encode("x");
  const relayed = await api(new Request(url, { method: "PUT", headers: { Authorization: `Bearer ${key}` }, body }));
  assert.equal(relayed.status, 503);
  assert.deepEqual(Object.fromEntries(relayed.headers), {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "referrer-policy": "no-referrer",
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
  assert.deepEqual(await readProgress(await sync()), { revision: 0, records: {} });
  assert.deepEqual(await readProgress(await sync({ revision: 0, records })), { revision: 1, records });
  const conflict = await sync({ revision: 0, records: {} });
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "revision_conflict" });
  assert.deepEqual(await readProgress(await sync()), { revision: 1, records });
  assert.equal((await studyClient(api, newKey())({ revision: 1, records })).status, 409);
});
