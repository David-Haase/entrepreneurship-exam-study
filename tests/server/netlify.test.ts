import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { handler as lambdaProgress } from "../../aws/progress.ts";
import netlifyProgress from "../../netlify/functions/progress.mts";
import type { LambdaProgressEvent } from "../../src/server/progress/lambda-transport.ts";
import { progressObjectKey } from "../../src/server/progress/s3-store.ts";
import {
  bank,
  bankId,
  bankRevision,
  blobsEnvironment,
  entryOf,
  invokeCredentialsUrl,
  newKey,
  oversizedBody,
  readProgress,
  sha256,
  storedProfile,
  useEnvironment
} from "./support.ts";

const config = {
  ESHIP_AWS_PROGRESS_FUNCTION: "arn:aws:lambda:eu-north-1:123456789012:function:study-progress",
  ESHIP_AWS_PROGRESS_REGION: "eu-north-1",
  ESHIP_S3_BUCKET: "test-bucket"
};

test("Netlify and Lambda preserve migrated resume links and protect concurrent legacy saves", async t => {
  const key = newKey();
  const credential = { accessKeyId: "unused-test-key", secretAccessKey: "unused-test-secret" };
  let blob: Record<string, string> | null = credential;
  useEnvironment(t, {
    ...blobsEnvironment,
    ESHIP_AWS_PROGRESS_FUNCTION: undefined,
    ESHIP_AWS_PROGRESS_REGION: config.ESHIP_AWS_PROGRESS_REGION,
    ESHIP_S3_BUCKET: config.ESHIP_S3_BUCKET
  });
  let blobReads = 0;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, invokeCredentialsUrl, "only the Blobs store may be fetched");
    assert.equal(request.method, "GET");
    assert.equal(request.headers.get("Authorization"), "Bearer blob-test-token");
    blobReads += 1;
    return Promise.resolve(blob ? Response.json(blob) : new Response(null, { status: 404 }));
  });

  let invokeFailure: { StatusCode: number; FunctionError?: string; Payload?: Uint8Array } | undefined;
  const clients = new Set<LambdaClient>();
  const invoke = t.mock.method(
    LambdaClient.prototype,
    "send",
    async function (this: LambdaClient, command: unknown, options?: { abortSignal?: unknown }) {
      assert.ok(command instanceof InvokeCommand);
      assert.ok(options?.abortSignal instanceof AbortSignal);
      assert.equal(command.input.FunctionName, config.ESHIP_AWS_PROGRESS_FUNCTION);
      assert.equal(command.input.InvocationType, "RequestResponse");
      assert.equal(await this.config.region(), config.ESHIP_AWS_PROGRESS_REGION);
      const credentials = await this.config.credentials();
      assert.equal(credentials.accessKeyId, blob?.accessKeyId);
      assert.equal(credentials.secretAccessKey, blob?.secretAccessKey);
      clients.add(this);
      if (invokeFailure) return invokeFailure;

      assert.ok(command.input.Payload instanceof Uint8Array);
      const event = JSON.parse(new TextDecoder().decode(command.input.Payload)) as LambdaProgressEvent;
      assert.deepEqual(Object.keys(event), [
        "rawPath",
        "rawQueryString",
        "requestContext",
        "headers",
        ...(event.requestContext.http.method === "PUT" ? ["body", "isBase64Encoded"] : [])
      ]);
      assert.equal(event.rawPath, "/api/progress");
      assert.deepEqual([...new URLSearchParams(event.rawQueryString).keys()], ["bank"]);
      assert.deepEqual(event.headers, {
        Authorization: `Bearer ${sha256(`study-progress-v2:${key}`)}`,
        "Content-Type": "application/json"
      });

      const result = await lambdaProgress(event);
      result.headers["set-cookie"] = "ignored=1";
      result.headers.authorization = "ignored";
      result.headers["x-upstream"] = "ignored";
      return { StatusCode: 200, Payload: Buffer.from(JSON.stringify(result)) };
    }
  );
  const destroyed = t.mock.method(LambdaClient.prototype, "destroy");
  const objects = new Map<string, { body: string; etag: string }>();
  let version = 0;
  t.mock.method(S3Client.prototype, "send", (command: unknown) => {
    assert.ok(command instanceof GetObjectCommand || command instanceof PutObjectCommand);
    const { Bucket, Key = "" } = command.input;
    assert.equal(Bucket, "test-bucket");
    const stored = objects.get(Key);
    if (command instanceof GetObjectCommand) {
      if (!stored) return Promise.reject(Object.assign(new Error("missing"), { name: "NoSuchKey" }));
      return Promise.resolve({ Body: { transformToString: () => Promise.resolve(stored.body) }, ETag: stored.etag });
    }
    const { IfMatch, IfNoneMatch, Body } = command.input;
    if ((IfNoneMatch === "*" && stored) || (IfMatch && IfMatch !== stored?.etag)) {
      return Promise.reject(Object.assign(new Error("precondition"), { $metadata: { httpStatusCode: 412 } }));
    }
    assert.ok(typeof Body === "string");
    objects.set(Key, { body: Body, etag: String(++version) });
    return Promise.resolve({});
  });

  const url = new URL("https://study.example/api/progress");
  url.search = new URLSearchParams({ bank: bankId, generation: "2", bankRevision, progressVersion: "6" }).toString();
  const sync = (body?: unknown, client = "6") => {
    url.searchParams.set("progressVersion", client);
    url.searchParams.set("ignored", "do-not-forward");
    return netlifyProgress(
      new Request(url, {
        method: body === undefined ? "GET" : "PUT",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
    );
  };
  const expectUnavailable = async (response: Response) => {
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "progress_unavailable" });
  };

  // Without a configured Lambda the function fails closed instead of reaching a fallback.
  await expectUnavailable(await sync());
  assert.equal(blobReads, 0);
  assert.equal(invoke.mock.callCount(), 0);

  const savedRecords = {
    Q1: { signature: "example", record: { recallAttempts: 1, practiceCount: 1, everIncorrect: true } }
  };
  const objectKey = progressObjectKey(storedProfile(key), bankId);
  objects.set(objectKey, { etag: String(++version), body: JSON.stringify({ revision: 1, records: savedRecords }) });
  process.env.ESHIP_AWS_PROGRESS_FUNCTION = config.ESHIP_AWS_PROGRESS_FUNCTION;
  const migrated = await sync();
  assert.equal(migrated.status, 200);
  assert.equal(migrated.headers.get("Set-Cookie"), null);
  assert.equal(migrated.headers.get("Authorization"), null);
  assert.equal(migrated.headers.get("X-Upstream"), null);
  assert.deepEqual(await migrated.json(), { revision: 1, records: savedRecords });
  const legacy = await readProgress(await sync(undefined, "2"));
  entryOf(legacy, "Q1").record = { recallAttempts: 2 };
  const overlap = await Promise.all([sync(legacy, "2"), sync(legacy, "2")]);
  assert.deepEqual(overlap.map(response => response.status).sort(), [200, 409]);
  const latest = {
    revision: 2,
    records: { Q1: { signature: "example", record: { recallAttempts: 2, practiceCount: 2, everIncorrect: true } } }
  };
  assert.deepEqual(await readProgress(await sync()), latest);
  assert.deepEqual(JSON.parse(objects.get(objectKey)?.body ?? ""), latest);

  url.searchParams.set("bank", bank);
  assert.deepEqual(await readProgress(await sync()), { revision: 0, records: {} });

  assert.equal(clients.size, 1);
  assert.equal(destroyed.mock.callCount(), 0);
  blob = { ...credential, secretAccessKey: "rotated-test-secret" };
  assert.deepEqual(await readProgress(await sync()), { revision: 0, records: {} });
  assert.equal(clients.size, 2);
  // The client for the replaced credentials releases its connections.
  assert.deepEqual(
    destroyed.mock.calls.map(call => call.this),
    [...clients].slice(0, 1)
  );

  const previousInvocations = invoke.mock.callCount();
  const previousReads = blobReads;
  const keyless = await netlifyProgress(new Request(url));
  assert.equal(keyless.status, 401);
  assert.equal(keyless.headers.get("WWW-Authenticate"), "Bearer");
  const rejected = await netlifyProgress(
    new Request(url, {
      method: "PUT",
      headers: { Authorization: `Bearer ${key}` },
      body: oversizedBody(),
      duplex: "half"
    })
  );
  assert.equal(rejected.status, 413);
  assert.deepEqual(await rejected.json(), { error: "progress_too_large" });

  delete process.env.ESHIP_AWS_PROGRESS_REGION;
  await expectUnavailable(await sync());
  assert.equal(blobReads, previousReads);
  process.env.ESHIP_AWS_PROGRESS_REGION = config.ESHIP_AWS_PROGRESS_REGION;

  for (const invalidBlob of [null, { accessKeyId: "unused-test-key" }]) {
    blob = invalidBlob;
    await expectUnavailable(await sync());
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
    await expectUnavailable(await sync());
  }
});

test("Netlify treats a Lambda answer with a non-string header as unavailable", async t => {
  useEnvironment(t, { ...blobsEnvironment, ...config });
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(Response.json({ accessKeyId: "unused-test-key", secretAccessKey: "unused-test-secret" }))
  );
  let headers: Record<string, unknown> = {};
  t.mock.method(LambdaClient.prototype, "send", () => {
    const result = { statusCode: 200, headers, body: '{"revision":0,"records":{}}', isBase64Encoded: false };
    return Promise.resolve({ StatusCode: 200, Payload: Buffer.from(JSON.stringify(result)) });
  });
  const url = new URL("https://study.example/api/progress");
  url.search = new URLSearchParams({ bank, generation: "2", progressVersion: "6" }).toString();
  const sync = () => netlifyProgress(new Request(url, { headers: { Authorization: `Bearer ${newKey()}` } }));

  headers = { "Content-Type": "application/json", "X-Count": "1" };
  assert.deepEqual(await readProgress(await sync()), { revision: 0, records: {} });
  headers = { "Content-Type": "application/json", "X-Count": 1 };
  const rejected = await sync();
  assert.equal(rejected.status, 503);
  assert.deepEqual(await rejected.json(), { error: "progress_unavailable" });
});
