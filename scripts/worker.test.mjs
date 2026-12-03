import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { createWorker } from "../worker/index.js";
import { createLocalD1 } from "./local-d1.mjs";
import netlifyProgress from "../netlify/functions/progress.mjs";
import { questionBankId, questionBankRevision } from "../netlify/functions/lib/retired-questions.mjs";

const bank = "Études am Montag 📝";
const records = { "S23-1": { signature: "question-v1", record: { recallAttempts: 1, parked: true } } };

function setup(t) {
  const { sqlite: database, binding } = createLocalD1();
  t.after(() => database.close());
  const env = { DB: binding };

  const worker = createWorker("<html>Study app</html>", "{\"questions\":[]}", {
    "/assets/test.png": { type: "image/png", data: "AQID" }
  }, ["/slides/L1.pdf"]);
  const key = randomBytes(32).toString("hex");

  function progress({ method = "GET", token = key, bankId = bank, body, headers = {} } = {}) {
    const url = new URL("https://study.example/api/progress");
    if (bankId !== null) url.searchParams.set("bank", bankId);
    const requestHeaders = new Headers(headers);
    if (token !== null) requestHeaders.set("Authorization", `Bearer ${token}`);
    if (body !== undefined && !requestHeaders.has("Content-Type")) {
      requestHeaders.set("Content-Type", "application/json");
    }
    const requestBody = typeof body === "string" || body instanceof ReadableStream ? body : JSON.stringify(body);
    return worker.fetch(new Request(url, {
      method, headers: requestHeaders, body: requestBody, duplex: "half"
    }), env);
  }

  return { database, env, worker, key, progress };
}

test("saves progress under the hashed key and isolates profiles and banks", async t => {
  const { database, key, progress } = setup(t);
  const initial = await progress();
  assert.equal(initial.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await initial.json(), { revision: 0, records: {} });
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM study_progress").get().count, 0);

  const created = await progress({ method: "PUT", body: { revision: 0, records } });
  assert.deepEqual(await created.json(), { revision: 1, records });
  const saved = database.prepare("SELECT profile_hash, bank_id FROM study_progress").get();
  assert.equal(saved.profile_hash, createHash("sha256").update(key).digest("hex"));
  assert.equal(saved.bank_id, bank);

  for (const options of [{ bankId: "Other Bank" }, { token: randomBytes(32).toString("hex") }]) {
    assert.deepEqual(await (await progress(options)).json(), { revision: 0, records: {} });
    assert.equal((await progress({ ...options, method: "PUT", body: { revision: 1, records } })).status, 409);
  }
  assert.deepEqual(await (await progress()).json(), { revision: 1, records });
});

test("accepts at most one writer from each revision and leaves stale writes unapplied", async t => {
  const { progress } = setup(t);
  const recordA = records;
  const recordB = { "question A": { signature: "v1", record: { parked: false } } };
  for (const revision of [0, 1]) {
    const result = await Promise.all([recordA, recordB].map(records =>
      progress({ method: "PUT", body: { revision, records } })
    ));
    assert.deepEqual(result.map(response => response.status).sort(), [200, 409]);
    const saved = await result.find(response => response.ok).json();
    assert.equal(saved.revision, revision + 1);
    assert.deepEqual(await (await progress()).json(), saved);
  }
  assert.equal((await progress({ method: "PUT", body: { revision: 0, records: {} } })).status, 409);
  assert.equal((await (await progress()).json()).revision, 2);
});

test("legacy Netlify clients save progress without dropping recall history or activity", async t => {
  const { env, key, worker } = setup(t);
  t.mock.method(globalThis, "fetch", (url, init) => worker.fetch(new Request(url, init), env));
  const url = new URL("https://study.example/api/progress");
  url.searchParams.set("bank", questionBankId);
  url.searchParams.set("bankRevision", questionBankRevision);
  url.searchParams.set("generation", "2");
  function sync(version, body) {
    url.searchParams.set("progressVersion", version);
    return netlifyProgress(new Request(url, {
      method: body === undefined ? "GET" : "PUT",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    }));
  }
  const analytics = { everIncorrect: true, firstRecallByDay: { "2026-12-02": [1796217600000, false] } };
  const activityByDay = { "2026-12-02": { "device-1": "new", "device-2": "retry" } };
  const entry = { signature: "question-v1", record: { recallAttempts: 1, ...analytics, activityByDay } };
  const id = "W23-24";
  assert.equal((await sync("4", { revision: 0, records: { [id]: entry } })).status, 200);
  const legacy = await (await sync("2")).json();
  assert.deepEqual(legacy.records[id].record, { recallAttempts: 1 });
  legacy.records[id].record.recallAttempts += 1;
  assert.equal((await sync("2", legacy)).status, 200);
  assert.equal((await sync("2", legacy)).status, 409);
  const recallClient = await (await sync("3")).json();
  assert.deepEqual(recallClient.records[id].record, { recallAttempts: 2, ...analytics });
  recallClient.records[id].record.recallAttempts += 1;
  assert.equal((await sync("3", recallClient)).status, 200);
  assert.deepEqual((await (await sync("4")).json()).records[id].record, { recallAttempts: 3, ...analytics, activityByDay });
});

test("scenario settings and per-card practice counts survive older clients", async t => {
  const { env, key, worker } = setup(t);
  t.mock.method(globalThis, "fetch", (url, init) => worker.fetch(new Request(url, init), env));
  const url = new URL("https://study.example/api/progress");
  url.searchParams.set("bank", questionBankId);
  url.searchParams.set("bankRevision", questionBankRevision);
  url.searchParams.set("generation", "2");
  function sync(version, body) {
    url.searchParams.set("progressVersion", version);
    return netlifyProgress(new Request(url, {
      method: body === undefined ? "GET" : "PUT",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    }));
  }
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
    const snapshot = await (await sync(version)).json();
    delete snapshot.records[scenarioId];
    snapshot.records[id].record.recallAttempts += 1;
    assert.equal((await sync(version, snapshot)).status, 200);
    assert.equal((await sync(version, snapshot)).status, 409);
  }
  const current = await (await sync("5")).json();
  assert.deepEqual(current.records, { ...seeded, [id]: { ...entry, record: { recallAttempts: 6, parked: true } } });
  current.records[scenarioId].record.examSamples = { enabled: false, updatedAt: 125 };
  assert.equal((await sync("5", current)).status, 200);
  assert.deepEqual((await (await sync("5")).json()).records, current.records);

  const withCounts = await (await sync("6")).json();
  withCounts.records[id].record.practiceCount = 8;
  assert.equal((await sync("6", withCounts)).status, 200);
  const previousClient = await (await sync("5")).json();
  delete previousClient.records[id].record.practiceCount;
  previousClient.records[id].record.recallAttempts += 1;
  previousClient.records[id].record.activityByDay = { "2026-12-03": { attempt1: "recall", attempt2: "retry" } };
  assert.equal((await sync("5", previousClient)).status, 200);
  assert.equal((await sync("5", previousClient)).status, 409);
  const final = await (await sync("6")).json();
  assert.equal(final.records[id].record.practiceCount, 10);
  assert.equal(final.records[id].record.recallAttempts, 7);
  assert.deepEqual(final.records[scenarioId], current.records[scenarioId]);
});

test("validates the request and bounds a chunked body without Content-Length", async t => {
  const { database, progress } = setup(t);
  assert.equal((await progress({ token: null })).status, 401);
  assert.equal((await progress({ token: "A".repeat(64) })).status, 401);
  assert.equal((await progress({ bankId: null })).status, 400);
  assert.equal((await progress({ bankId: "x".repeat(257) })).status, 400);
  assert.equal((await progress({ method: "POST" })).status, 405);
  assert.equal((await progress({ method: "PUT", body: "{}", headers: { "Content-Type": "text/plain" } })).status, 415);
  for (const body of [
    "{", { revision: -1, records }, { revision: 0, records: [] },
    { revision: 0, records: { "S23-1": { signature: "", record: {} } } },
    '{"revision":0,"records":{"__proto__":{"signature":"valid","record":{}}}}'
  ]) {
    assert.equal((await progress({ method: "PUT", body })).status, 400);
  }
  const oversized = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    }
  });
  assert.equal((await progress({ method: "PUT", body: oversized })).status, 413);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM study_progress").get().count, 0);
});

test("serves embedded resources and forwards known PDFs with Range and HEAD intact", async t => {
  const { env, worker } = setup(t);
  const fetch = (route, init) => worker.fetch(new Request(new URL(route, "https://study.example"), init), env);
  assert.equal(await (await fetch("/")).text(), "<html>Study app</html>");
  assert.deepEqual(await (await fetch("/questions.json")).json(), { questions: [] });
  assert.equal((await fetch("/variants_patch.json")).status, 404);
  const sidecar = '{"G1-1":[{"id":"v2"},{"id":"v3"}]}';
  const variantsWorker = createWorker("<html>Study app</html>", '{"questions":[]}', {}, [], sidecar);
  const patch = await variantsWorker.fetch(new Request("https://study.example/variants_patch.json"), env);
  assert.equal(await patch.text(), sidecar);
  assert.equal(await (await fetch("/assets/test.png", { method: "HEAD" })).text(), "");
  assert.deepEqual(Array.from(new Uint8Array(await (await fetch("/assets/test.png")).arrayBuffer())), [1, 2, 3]);
  assert.equal((await fetch("/slides/L1.pdf")).status, 404);

  const calls = [];
  env.ASSETS = { fetch: request => {
    calls.push(request);
    return new Response(null, { status: 206 });
  } };
  assert.equal((await fetch("/slides/L1.pdf", { headers: { Range: "bytes=0-99" } })).status, 206);
  assert.equal(calls[0].headers.get("Range"), "bytes=0-99");
  await fetch("/slides/L1.pdf", { method: "HEAD" });
  assert.equal(calls[1].method, "HEAD");
  assert.equal((await fetch("/slides/other.pdf")).status, 404);
  assert.equal(calls.length, 2);
});
