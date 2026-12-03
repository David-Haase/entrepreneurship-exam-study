import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { createWorker } from "../worker/index.js";
import { handler as lambdaProgress } from "../aws/progress.mjs";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createLocalD1 } from "./local-d1.mjs";
import netlifyProgress from "../netlify/functions/progress.mjs";
import { questionBankId, questionBankRevision } from "../netlify/functions/lib/retired-questions.mjs";
import { progressObjectKey } from "../netlify/functions/lib/progress-s3.mjs";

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

test("exports full profiles without exposing them and freezes both creates and updates", async t => {
  const { env, database, worker, progress } = setup(t);
  const token = randomBytes(32).toString("hex");
  env.ESHIP_MIGRATION_KEY = token;
  const request = (query = "", method = "GET", credential = token) => worker.fetch(new Request(
    `https://study.example/api/progress-migration${query}`,
    { method, headers: { Authorization: `Bearer ${credential}` } }
  ), env);
  assert.equal((await request("?page=1", "GET", "0".repeat(64))).status, 404);
  const largeRecords = { Q1: { signature: "v1", record: { detail: "ä".repeat(80_000) } } };
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await progress({ method: "PUT", bankId: `bank-${index}`, body: { revision: 0, records: largeRecords } })).status, 200);
  }
  assert.deepEqual(await (await request("?action=freeze", "POST")).json(), { frozen: true, count: 5 });
  assert.equal((await progress({ method: "PUT", bankId: "bank-0", body: { revision: 1, records: {} } })).status, 503);
  assert.equal((await progress({ method: "PUT", bankId: "new-bank", body: { revision: 0, records: {} } })).status, 503);
  assert.deepEqual(await (await progress({ bankId: "bank-0" })).json(), { revision: 1, records: largeRecords });
  const page = await (await request("?page=1")).json();
  assert.equal(page.rows.length, 4);
  assert.deepEqual(JSON.parse(page.rows[0].records), largeRecords);
  const cursor = new URLSearchParams({ page: "1", ...page.next });
  const second = await (await request(`?${cursor}`)).json();
  assert.deepEqual([...page.rows, ...second.rows].map(row => row.bank_id), ["bank-0", "bank-1", "bank-2", "bank-3", "bank-4"]);
  assert.deepEqual(await (await request("?action=thaw", "POST")).json(), { frozen: false, count: 5 });
  assert.equal((await progress({ method: "PUT", bankId: "bank-0", body: { revision: 1, records } })).status, 200);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM study_progress").get().count, 5);
});

test("Netlify and Lambda preserve migrated resume links and protect concurrent legacy saves", async t => {
  const { env, key, worker, database } = setup(t);
  const config = {
    ESHIP_AWS_PROGRESS_FUNCTION: "arn:aws:lambda:eu-north-1:123456789012:function:study-progress",
    ESHIP_AWS_PROGRESS_REGION: "eu-north-1",
    ESHIP_S3_BUCKET: "test-bucket"
  };
  const credential = { accessKeyId: "unused-test-key", secretAccessKey: "unused-test-secret" };
  let blob = credential;
  const oldContext = globalThis.netlifyBlobsContext;
  globalThis.netlifyBlobsContext = Buffer.from(JSON.stringify({
    deployID: "testdeploy",
    siteID: "testsite",
    token: "blob-test-token",
    primaryRegion: "eu-central-1",
    edgeURL: "https://cached.example",
    uncachedEdgeURL: "https://uncached.example"
  })).toString("base64");
  const oldConfig = Object.fromEntries(Object.keys(config).map(name => [name, process.env[name]]));
  t.after(() => {
    globalThis.netlifyBlobsContext = oldContext;
    for (const [name, value] of Object.entries(oldConfig)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  delete process.env.ESHIP_AWS_PROGRESS_FUNCTION;
  let blobReads = 0;
  let legacyRequests = 0;
  t.mock.method(globalThis, "fetch", (url, init) => {
    const request = new Request(url, init);
    const target = new URL(request.url);
    if (target.origin === "https://uncached.example") {
      assert.equal(target.pathname, "/region:eu-central-1/testsite/deploy:testdeploy:study-sync-private/aws-lambda-invoke");
      assert.equal(request.method, "GET");
      assert.equal(request.headers.get("Authorization"), "Bearer blob-test-token");
      blobReads += 1;
      return blob ? Response.json(blob) : new Response(null, { status: 404 });
    }
    assert.equal(target.origin, "https://entrepreneurship-study.johannakrickow.chatgpt.site");
    assert.equal(target.pathname, "/api/progress");
    assert.equal(init.redirect, "error");
    legacyRequests += 1;
    return worker.fetch(request, env);
  });

  let invokeFailure;
  const clients = new Set();
  const invoke = t.mock.method(LambdaClient.prototype, "send", async function (command, options) {
    assert.ok(command instanceof InvokeCommand);
    assert.ok(options.abortSignal instanceof AbortSignal);
    assert.equal(command.input.FunctionName, config.ESHIP_AWS_PROGRESS_FUNCTION);
    assert.equal(command.input.InvocationType, "RequestResponse");
    assert.equal(await this.config.region(), config.ESHIP_AWS_PROGRESS_REGION);
    const credentials = await this.config.credentials();
    assert.equal(credentials.accessKeyId, blob.accessKeyId);
    assert.equal(credentials.secretAccessKey, blob.secretAccessKey);
    clients.add(this);
    if (invokeFailure) return invokeFailure;

    const event = JSON.parse(new TextDecoder().decode(command.input.Payload));
    assert.deepEqual(Object.keys(event), [
      "rawPath", "rawQueryString", "requestContext", "headers",
      ...(event.requestContext.http.method === "PUT" ? ["body", "isBase64Encoded"] : [])
    ]);
    assert.equal(event.rawPath, "/api/progress");
    assert.deepEqual([...new URLSearchParams(event.rawQueryString).keys()], ["bank"]);
    const masked = createHash("sha256").update(`study-progress-v2:${key}`).digest("hex");
    assert.deepEqual(event.headers, {
      Authorization: `Bearer ${masked}`,
      "Content-Type": "application/json"
    });

    const result = await lambdaProgress(event);
    result.headers["set-cookie"] = "ignored=1";
    result.headers.authorization = "ignored";
    result.headers["x-upstream"] = "ignored";
    return { StatusCode: 200, Payload: Buffer.from(JSON.stringify(result)) };
  });
  const objects = new Map();
  let version = 0;
  t.mock.method(S3Client.prototype, "send", async command => {
    const { Bucket, Key, Body, IfMatch, IfNoneMatch } = command.input;
    assert.equal(Bucket, "test-bucket");
    const stored = objects.get(Key);
    if (command instanceof GetObjectCommand) {
      if (!stored) throw Object.assign(new Error(), { name: "NoSuchKey" });
      return { Body: { transformToString: async () => stored.body }, ETag: stored.etag };
    }
    assert.ok(command instanceof PutObjectCommand);
    if ((IfNoneMatch === "*" && stored) || (IfMatch && IfMatch !== stored?.etag)) {
      throw Object.assign(new Error(), { $metadata: { httpStatusCode: 412 } });
    }
    objects.set(Key, { body: Body, etag: String(++version) });
  });
  const url = new URL("https://study.example/api/progress");
  url.search = new URLSearchParams({ bank: questionBankId, generation: "2", bankRevision: questionBankRevision, progressVersion: "6" });
  const sync = (body, client = "6") => {
    url.searchParams.set("progressVersion", client);
    url.searchParams.set("ignored", "do-not-forward");
    return netlifyProgress(new Request(url, {
      method: body === undefined ? "GET" : "PUT",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    }));
  };
  const savedRecords = {
    Q1: { signature: "example", record: { recallAttempts: 1, practiceCount: 1, everIncorrect: true } }
  };
  const saved = await (await sync({ revision: 0, records: savedRecords })).json();
  for (const row of database.prepare("SELECT * FROM study_progress").all()) {
    objects.set(progressObjectKey(row.profile_hash, row.bank_id), {
      etag: String(++version),
      body: JSON.stringify({ revision: row.revision, records: JSON.parse(row.records) })
    });
  }
  Object.assign(process.env, config);
  const migrated = await sync();
  assert.equal(migrated.status, 200);
  assert.equal(migrated.headers.get("Set-Cookie"), null);
  assert.equal(migrated.headers.get("Authorization"), null);
  assert.equal(migrated.headers.get("X-Upstream"), null);
  assert.deepEqual(await migrated.json(), saved);
  const legacy = await (await sync(undefined, "2")).json();
  legacy.records.Q1.record = { recallAttempts: 2 };
  const overlap = await Promise.all([sync(legacy, "2"), sync(legacy, "2")]);
  assert.deepEqual(overlap.map(response => response.status).sort(), [200, 409]);
  const latest = await (await sync()).json();
  assert.deepEqual(latest, { revision: 2, records: {
    Q1: { signature: "example", record: { recallAttempts: 2, practiceCount: 2, everIncorrect: true } }
  } });
  assert.equal(database.prepare("SELECT revision FROM study_progress").get().revision, 1);

  url.searchParams.set("bank", bank);
  const fresh = await sync();
  assert.deepEqual(await fresh.json(), { revision: 0, records: {} });

  assert.equal(clients.size, 1);
  blob = { ...credential, secretAccessKey: "rotated-test-secret" };
  assert.deepEqual(await (await sync()).json(), { revision: 0, records: {} });
  assert.equal(clients.size, 2);

  const previousInvocations = invoke.mock.callCount();
  const previousReads = blobReads;
  const keyless = await netlifyProgress(new Request(url));
  assert.equal(keyless.status, 401);
  assert.equal(keyless.headers.get("WWW-Authenticate"), "Bearer");
  const oversized = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    }
  });
  const rejected = await netlifyProgress(new Request(url, {
    method: "PUT", headers: { Authorization: `Bearer ${key}` }, body: oversized, duplex: "half"
  }));
  assert.equal(rejected.status, 413);
  assert.deepEqual(await rejected.json(), { error: "progress_too_large" });

  delete process.env.ESHIP_AWS_PROGRESS_REGION;
  const missingRegion = await sync();
  assert.equal(missingRegion.status, 503);
  assert.deepEqual(await missingRegion.json(), { error: "progress_unavailable" });
  assert.equal(blobReads, previousReads);
  process.env.ESHIP_AWS_PROGRESS_REGION = config.ESHIP_AWS_PROGRESS_REGION;

  for (const invalidBlob of [null, { accessKeyId: "unused-test-key" }]) {
    blob = invalidBlob;
    const unavailable = await sync();
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { error: "progress_unavailable" });
  }
  assert.equal(blobReads, previousReads + 2);
  blob = credential;
  assert.equal(invoke.mock.callCount(), previousInvocations);

  for (const result of [
    { StatusCode: 200, FunctionError: "Unhandled", Payload: Buffer.from("{}") },
    { StatusCode: 202 },
    { StatusCode: 200, Payload: Buffer.from("{}") }
  ]) {
    invokeFailure = result;
    const unavailable = await sync();
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { error: "progress_unavailable" });
  }
  assert.equal(legacyRequests, 1);
});

test("Lambda bounds requests and only accepts the progress route", async t => {
  const s3 = t.mock.method(S3Client.prototype, "send", async () => {
    throw new Error("Malformed requests must not access the bucket");
  });
  const event = {
    rawPath: "/api/progress",
    rawQueryString: new URLSearchParams({ bank }).toString(),
    requestContext: { http: { method: "PUT" } },
    headers: { Authorization: `Bearer ${"a".repeat(64)}`, "Content-Type": "application/json" }
  };
  const noToken = await lambdaProgress({ ...event, headers: {} });
  assert.equal(noToken.statusCode, 401);
  assert.equal(noToken.headers["www-authenticate"], "Bearer");
  assert.deepEqual(JSON.parse(noToken.body), { error: "invalid_sync_key" });
  const wrongPath = await lambdaProgress({ ...event, rawPath: "/api/progress-migration" });
  assert.equal(wrongPath.statusCode, 404);
  assert.deepEqual(JSON.parse(wrongPath.body), { error: "not_found" });
  const wrongMethod = await lambdaProgress({ ...event, requestContext: { http: { method: "TRACE" } } });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, "GET, PUT");
  const wrongBank = await lambdaProgress({ ...event, rawQueryString: "bank=a&bank=b" });
  assert.equal(wrongBank.statusCode, 400);
  assert.deepEqual(JSON.parse(wrongBank.body), { error: "invalid_bank" });

  const body = "ä".repeat(512 * 1024 + 1);
  for (const isBase64Encoded of [false, true]) {
    const rejected = await lambdaProgress({
      ...event,
      isBase64Encoded,
      body: isBase64Encoded ? Buffer.from(body).toString("base64") : body
    });
    assert.equal(rejected.statusCode, 413);
    assert.equal(rejected.headers["cache-control"], "no-store");
    assert.equal(rejected.isBase64Encoded, false);
    assert.deepEqual(JSON.parse(rejected.body), { error: "progress_too_large" });
  }
  assert.equal(s3.mock.callCount(), 0);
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
