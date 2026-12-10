import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LambdaProgressEvent } from "../../src/server/progress/lambda-transport.ts";
import { progressObjectKey } from "../../src/server/progress/s3-store.ts";
import { currentBank, currentProgressVersion } from "../../src/shared/progress.ts";
import {
  bank,
  isolatedAwsEnvironment,
  newKey,
  sha256,
  startStub,
  useEnvironment,
  type StubRequest,
  type StubResponse
} from "./support.ts";

type Handler = typeof import("../../aws/progress.ts").handler;

const root = fileURLToPath(new URL("../../", import.meta.url));
const bucket = "test-bucket";

function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(path.join(tmpdir(), "progress-lambda-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

let loads = 0;
/** Builds the Lambda bundle and imports a fresh copy, so its S3 client reads the current environment. */
async function bundledHandler(t: TestContext): Promise<Handler> {
  const outRoot = temporaryDirectory(t);
  execFileSync(process.execPath, ["scripts/build-lambda.ts", "--no-zip", outRoot], { cwd: root, stdio: "pipe" });
  assert.equal(existsSync(path.join(outRoot, "lambda.zip")), false);
  const bundle = pathToFileURL(path.join(outRoot, "lambda/aws/progress.mjs"));
  bundle.searchParams.set("load", String((loads += 1)));
  return ((await import(bundle.href)) as { handler: Handler }).handler;
}

function progressEvent(key: string, method: string, body?: unknown): LambdaProgressEvent {
  return {
    rawPath: "/api/progress",
    rawQueryString: new URLSearchParams({ bank }).toString(),
    requestContext: { http: { method } },
    progressVersion: currentProgressVersion,
    bankRevision: currentBank.revision,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    ...(body !== undefined && { body: Buffer.from(JSON.stringify(body)).toString("base64"), isBase64Encoded: true })
  };
}

function s3Error(status: number, code: string): StubResponse {
  return {
    status,
    headers: { "Content-Type": "application/xml" },
    body: `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`
  };
}

function s3PreconditionFailed(headers: StubRequest["headers"], stored: { etag: string } | undefined): boolean {
  if (headers["if-none-match"] === "*" && stored) return true;
  const ifMatch = headers["if-match"];
  return ifMatch !== undefined && ifMatch !== stored?.etag;
}

test("the bundled Lambda loads on its own and answers without AWS", async t => {
  const handler = await bundledHandler(t);
  const event = {
    rawPath: "/api/progress",
    rawQueryString: "bank=b",
    progressVersion: currentProgressVersion,
    bankRevision: currentBank.revision,
    requestContext: { http: { method: "GET" } }
  };

  const notFound = await handler({ ...event, rawPath: "/api/other" });
  assert.equal(notFound.statusCode, 404);
  assert.deepEqual(JSON.parse(notFound.body), { error: "not_found" });
  const unauthorized = await handler({ ...event, headers: {} });
  assert.equal(unauthorized.statusCode, 401);
  assert.equal(unauthorized.headers["www-authenticate"], "Bearer");
  assert.deepEqual(JSON.parse(unauthorized.body), { error: "invalid_sync_key" });
});

test("the Lambda build fails instead of skipping the archive when zip is missing", t => {
  const outRoot = temporaryDirectory(t);
  const build = spawnSync(process.execPath, ["scripts/build-lambda.ts", outRoot], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: path.join(outRoot, "no-tools") }
  });
  assert.equal(build.status, 1);
  assert.match(build.stderr, /zip is unavailable/);
  assert.equal(existsSync(path.join(outRoot, "lambda.zip")), false);
});

test("a checkout with symlinked dependencies builds the same Lambda bundle", t => {
  const linked = temporaryDirectory(t);
  for (const entry of readdirSync(root)) {
    if (entry === "scripts") cpSync(path.join(root, entry), path.join(linked, entry), { recursive: true });
    else if (entry !== ".git" && entry !== "dist") symlinkSync(path.join(root, entry), path.join(linked, entry));
  }
  const bundles = [root, linked].map(cwd => {
    const outRoot = temporaryDirectory(t);
    execFileSync(process.execPath, ["scripts/build-lambda.ts", "--no-zip", outRoot], { cwd, stdio: "pipe" });
    return readFileSync(path.join(outRoot, "lambda/aws/progress.mjs"));
  });
  assert.ok(bundles[0]?.equals(bundles[1] ?? Buffer.alloc(0)), "The release fingerprint depends on the checkout");
});

test("the bundled Lambda saves revisions in S3 with conditional writes", async t => {
  const objects = new Map<string, { body: string; etag: string }>();
  const requests: string[] = [];
  let version = 0;
  let concurrentWrite: (() => void) | undefined;
  const endpoint = await startStub(t, ({ method, url, headers, body }) => {
    const prefix = `/${bucket}/`;
    assert.ok(url.pathname.startsWith(prefix), url.pathname);
    const key = decodeURIComponent(url.pathname.slice(prefix.length));
    const condition = headers["if-match"] ?? headers["if-none-match"];
    requests.push(`${method} ${key}${condition === undefined ? "" : ` ${condition}`}`);
    if (method === "GET") {
      const stored = objects.get(key);
      if (!stored) return s3Error(404, "NoSuchKey");
      return { status: 200, headers: { "Content-Type": "application/json", ETag: stored.etag }, body: stored.body };
    }
    assert.equal(method, "PUT");
    assert.equal(headers["content-type"], "application/json");
    concurrentWrite?.();
    if (s3PreconditionFailed(headers, objects.get(key))) {
      return s3Error(412, "PreconditionFailed");
    }
    const etag = `"${String((version += 1))}"`;
    objects.set(key, { body: body.toString("utf8"), etag });
    return { status: 200, headers: { ETag: etag } };
  });
  useEnvironment(t, {
    ...isolatedAwsEnvironment,
    AWS_REGION: "eu-north-1",
    AWS_ENDPOINT_URL_S3: endpoint,
    ESHIP_S3_BUCKET: bucket
  });
  const handler = await bundledHandler(t);
  const key = newKey();
  const objectKey = progressObjectKey(sha256(key), bank);
  const sync = async (expectedStatus: number, body?: unknown): Promise<unknown> => {
    const result = await handler(progressEvent(key, body === undefined ? "GET" : "PUT", body));
    assert.equal(result.statusCode, expectedStatus, result.body);
    assert.equal(result.headers["cache-control"], "no-store");
    return JSON.parse(result.body);
  };
  const first = { Q1: { signature: "v1", record: { recallAttempts: 1 } } };
  const second = { Q1: { signature: "v1", record: { recallAttempts: 2 } } };
  const other = { Q2: { signature: "v1", record: { parked: true } } };

  assert.deepEqual(await sync(200), { revision: 0, records: {} });
  assert.deepEqual(await sync(200, { revision: 0, records: first }), { revision: 1, records: first });
  assert.deepEqual(await sync(409, { revision: 0, records: second }), { error: "revision_conflict" });
  assert.deepEqual(await sync(200, { revision: 1, records: second }), { revision: 2, records: second });
  // Another writer saves between the Lambda's read and its conditional write.
  concurrentWrite = () => {
    concurrentWrite = undefined;
    objects.set(objectKey, { body: JSON.stringify({ revision: 3, records: other }), etag: '"concurrent"' });
  };
  assert.deepEqual(await sync(409, { revision: 2, records: first }), { error: "revision_conflict" });
  assert.deepEqual(await sync(200), { revision: 3, records: other });

  assert.deepEqual(requests, [
    `GET ${objectKey}`,
    `PUT ${objectKey} *`,
    `PUT ${objectKey} *`,
    `GET ${objectKey}`,
    `PUT ${objectKey} "1"`,
    `GET ${objectKey}`,
    `PUT ${objectKey} "2"`,
    `GET ${objectKey}`
  ]);
  assert.deepEqual([...objects.keys()], [objectKey]);
});

test("the bundled Lambda reports progress as unavailable without a bucket and sends nothing", async t => {
  let requests = 0;
  const endpoint = await startStub(t, () => {
    requests += 1;
    return s3Error(500, "InternalError");
  });
  useEnvironment(t, {
    ...isolatedAwsEnvironment,
    AWS_REGION: "eu-north-1",
    AWS_ENDPOINT_URL_S3: endpoint,
    ESHIP_S3_BUCKET: undefined
  });
  const handler = await bundledHandler(t);
  const key = newKey();
  for (const event of [progressEvent(key, "GET"), progressEvent(key, "PUT", { revision: 0, records: {} })]) {
    const result = await handler(event);
    assert.equal(result.statusCode, 503);
    assert.deepEqual(JSON.parse(result.body), { error: "progress_unavailable" });
  }
  assert.equal(requests, 0);
});

test("an older deploy cannot touch S3 even when it uses the current protocol", async t => {
  let requests = 0;
  const endpoint = await startStub(t, () => {
    requests += 1;
    return s3Error(500, "InternalError");
  });
  useEnvironment(t, {
    ...isolatedAwsEnvironment,
    AWS_REGION: "eu-north-1",
    AWS_ENDPOINT_URL_S3: endpoint,
    ESHIP_S3_BUCKET: bucket
  });
  const handler = await bundledHandler(t);
  const preRelease = progressEvent(newKey(), "PUT", { revision: 0, records: {} });
  delete preRelease.bankRevision;
  for (const event of [preRelease, { ...preRelease, bankRevision: "old-bank" }]) {
    const result = await handler(event);
    assert.equal(result.statusCode, 410);
    assert.deepEqual(JSON.parse(result.body), { error: "reload_after_bank_update" });
  }
  assert.equal(requests, 0);
});
