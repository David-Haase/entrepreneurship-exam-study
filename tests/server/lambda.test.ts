import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { S3Client } from "@aws-sdk/client-s3";
import { handler as lambdaProgress } from "../../aws/progress.ts";
import type { LambdaProgressEvent } from "../../src/server/progress/lambda-transport.ts";
import { currentBank, currentProgressVersion } from "../../src/shared/progress.ts";
import { bank } from "./support.ts";

test("an older Netlify deploy can neither read nor write through the current Lambda", async t => {
  const s3 = t.mock.method(S3Client.prototype, "send", () => Promise.reject(new Error("Unexpected bucket access")));
  for (const method of ["GET", "PUT"]) {
    const result = await lambdaProgress({
      rawPath: "/api/progress",
      rawQueryString: new URLSearchParams({ bank }).toString(),
      requestContext: { http: { method } },
      headers: { Authorization: `Bearer ${"a".repeat(64)}`, "Content-Type": "application/json" },
      ...(method === "PUT" && { body: JSON.stringify({ revision: 0, records: {} }) })
    });
    assert.equal(result.statusCode, 410);
    assert.deepEqual(JSON.parse(result.body), { error: "reload_after_bank_update" });
  }
  assert.equal(s3.mock.callCount(), 0);
});

test("Lambda bounds requests and only accepts the progress route", async t => {
  const s3 = t.mock.method(S3Client.prototype, "send", () =>
    Promise.reject(new Error("Malformed requests must not access the bucket"))
  );
  const event: LambdaProgressEvent = {
    rawPath: "/api/progress",
    rawQueryString: new URLSearchParams({ bank }).toString(),
    progressVersion: currentProgressVersion,
    bankRevision: currentBank.revision,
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
