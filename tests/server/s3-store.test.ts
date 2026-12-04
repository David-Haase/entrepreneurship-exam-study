import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { S3Client } from "@aws-sdk/client-s3";
import { maxBankBytes } from "../../src/server/progress/api.ts";
import { createS3ProgressStore, progressObjectKey } from "../../src/server/progress/s3-store.ts";
import { mockS3Bucket } from "./support.ts";

const profile = "a".repeat(64);
const slot = { profile, bank: "bank" };
const signal = new AbortController().signal;
const utf8 = new TextEncoder();

function mockStore(t: TestContext) {
  const bucket = mockS3Bucket(t);
  t.after(() => {
    assert.ok(
      bucket.signals.every(passed => passed === signal),
      "every S3 call carries the caller's signal"
    );
  });
  return { ...bucket, store: createS3ProgressStore(new S3Client({ region: "eu-north-1" }), "test-bucket") };
}

test("names each profile and bank as a base64url object below the S3 key limit", () => {
  assert.equal(progressObjectKey(profile, "Études 📝"), `profiles/${profile}/w4l0dWRlcyDwn5Od.json`);
  const keyBytes = (bank: string) => utf8.encode(progressObjectKey(profile, bank)).byteLength;
  assert.equal(maxBankBytes, 708);
  assert.ok(keyBytes("x".repeat(maxBankBytes)) <= 1024);
  assert.ok(keyBytes("x".repeat(maxBankBytes + 1)) > 1024);
});

test("writes with If-None-Match for new documents and If-Match for updates", async t => {
  const { store, objects, puts } = mockStore(t);
  const key = progressObjectKey(profile, "bank");
  assert.equal(await store.read(slot, signal), null);
  assert.equal(await store.write(slot, 1, '{"revision":2,"records":{}}', signal), false);
  assert.equal(puts.length, 0);

  assert.equal(
    await store.write(slot, 0, '{"revision":1,"records":{"Q1":{"signature":"v1","record":{}}}}', signal),
    true
  );
  assert.deepEqual(puts.at(-1), { Key: key, IfMatch: undefined, IfNoneMatch: "*", ContentType: "application/json" });
  assert.equal(objects.get(key)?.body, '{"revision":1,"records":{"Q1":{"signature":"v1","record":{}}}}');
  assert.equal(await store.write(slot, 0, '{"revision":1,"records":{}}', signal), false);

  assert.equal(await store.write(slot, 1, '{"revision":2,"records":{}}', signal), true);
  assert.deepEqual(puts.at(-1), { Key: key, IfMatch: "1", IfNoneMatch: undefined, ContentType: "application/json" });
  assert.deepEqual(await store.read(slot, signal), { revision: 2, records: {} });
  const attempts = puts.length;
  assert.equal(await store.write(slot, 1, '{"revision":2,"records":{}}', signal), false);
  assert.equal(puts.length, attempts);
});

test("treats a changed ETag as a conflict and other failures as errors", async t => {
  const { store, objects, fail } = mockStore(t);
  const key = progressObjectKey(profile, "bank");
  objects.set(key, { body: '{"revision":1,"records":{}}', etag: "old" });
  const concurrent = store.write(slot, 1, '{"revision":2,"records":{}}', signal);
  objects.set(key, { body: '{"revision":1,"records":{}}', etag: "new" });
  assert.equal(await concurrent, false);
  assert.equal(objects.get(key)?.etag, "new");

  for (const corrupt of [
    { body: '{"revision":1,"records":{}}' },
    { body: '{"revision":0,"records":{}}', etag: "e" },
    { body: '{"revision":1,"records":[]}', etag: "e" },
    { body: "{", etag: "e" }
  ]) {
    objects.set(key, corrupt);
    await assert.rejects(store.read(slot, signal));
  }
  objects.set(key, { body: `{"revision":${String(Number.MAX_SAFE_INTEGER)},"records":{}}`, etag: "e" });
  assert.equal((await store.read(slot, signal))?.revision, Number.MAX_SAFE_INTEGER);

  fail(Object.assign(new Error("conflict"), { $metadata: { httpStatusCode: 409 } }));
  await assert.rejects(store.read(slot, signal));
  assert.equal(await store.write(slot, 0, '{"revision":1,"records":{}}', signal), false);
  fail(Object.assign(new Error("unavailable"), { $metadata: { httpStatusCode: 503 } }));
  await assert.rejects(store.write(slot, 0, '{"revision":1,"records":{}}', signal));
});
