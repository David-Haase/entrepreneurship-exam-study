import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { maxBankBytes } from "../../src/server/progress/api.ts";
import { createS3ProgressStore, progressObjectKey } from "../../src/server/progress/s3-store.ts";

const profile = "a".repeat(64);
const signal = new AbortController().signal;
const utf8 = new TextEncoder();

interface StoredObject {
  body: string;
  etag?: string;
}

function mockBucket(t: TestContext) {
  const objects = new Map<string, StoredObject>();
  const puts: { Key?: string; IfMatch?: string; IfNoneMatch?: string; ContentType?: string }[] = [];
  let version = 0;
  let failure: Error | undefined;
  t.mock.method(S3Client.prototype, "send", (command: unknown, options?: { abortSignal?: AbortSignal }) => {
    assert.equal(options?.abortSignal, signal);
    if (failure) return Promise.reject(failure);
    if (command instanceof GetObjectCommand) {
      assert.equal(command.input.Bucket, "test-bucket");
      const stored = objects.get(command.input.Key ?? "");
      if (!stored) return Promise.reject(Object.assign(new Error("missing"), { name: "NoSuchKey" }));
      return Promise.resolve({ Body: { transformToString: () => Promise.resolve(stored.body) }, ETag: stored.etag });
    }
    assert.ok(command instanceof PutObjectCommand);
    const { Bucket, Key = "", Body, IfMatch, IfNoneMatch, ContentType } = command.input;
    assert.equal(Bucket, "test-bucket");
    puts.push({ Key, IfMatch, IfNoneMatch, ContentType });
    const stored = objects.get(Key);
    if ((IfNoneMatch === "*" && stored) || (IfMatch && IfMatch !== stored?.etag)) {
      return Promise.reject(Object.assign(new Error("precondition"), { $metadata: { httpStatusCode: 412 } }));
    }
    assert.ok(typeof Body === "string");
    objects.set(Key, { body: Body, etag: String(++version) });
    return Promise.resolve({});
  });
  const store = createS3ProgressStore(new S3Client({ region: "eu-north-1" }), "test-bucket");
  return { store, objects, puts, fail: (error: Error) => (failure = error) };
}

test("names each profile and bank as a base64url object below the S3 key limit", () => {
  assert.equal(progressObjectKey(profile, "Études 📝"), `profiles/${profile}/w4l0dWRlcyDwn5Od.json`);
  const keyBytes = (bank: string) => utf8.encode(progressObjectKey(profile, bank)).byteLength;
  assert.equal(maxBankBytes, 708);
  assert.ok(keyBytes("x".repeat(maxBankBytes)) <= 1024);
  assert.ok(keyBytes("x".repeat(maxBankBytes + 1)) > 1024);
});

test("writes with If-None-Match for new documents and If-Match for updates", async t => {
  const { store, objects, puts } = mockBucket(t);
  const key = progressObjectKey(profile, "bank");
  assert.equal(await store.read(profile, "bank", signal), null);
  assert.equal(await store.write(profile, "bank", 1, "{}", signal), false);
  assert.equal(puts.length, 0);

  assert.equal(await store.write(profile, "bank", 0, '{"Q1":{"signature":"v1","record":{}}}', signal), true);
  assert.deepEqual(puts.at(-1), { Key: key, IfMatch: undefined, IfNoneMatch: "*", ContentType: "application/json" });
  assert.equal(objects.get(key)?.body, '{"revision":1,"records":{"Q1":{"signature":"v1","record":{}}}}');
  assert.equal(await store.write(profile, "bank", 0, "{}", signal), false);

  assert.equal(await store.write(profile, "bank", 1, "{}", signal), true);
  assert.deepEqual(puts.at(-1), { Key: key, IfMatch: "1", IfNoneMatch: undefined, ContentType: "application/json" });
  assert.deepEqual(await store.read(profile, "bank", signal), { revision: 2, records: {} });
  const attempts = puts.length;
  assert.equal(await store.write(profile, "bank", 1, "{}", signal), false);
  assert.equal(puts.length, attempts);
});

test("treats a changed ETag as a conflict and other failures as errors", async t => {
  const { store, objects, fail } = mockBucket(t);
  const key = progressObjectKey(profile, "bank");
  objects.set(key, { body: '{"revision":1,"records":{}}', etag: "old" });
  const concurrent = store.write(profile, "bank", 1, "{}", signal);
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
    await assert.rejects(store.read(profile, "bank", signal));
  }
  objects.set(key, { body: `{"revision":${String(Number.MAX_SAFE_INTEGER)},"records":{}}`, etag: "e" });
  assert.equal((await store.read(profile, "bank", signal))?.revision, Number.MAX_SAFE_INTEGER);

  fail(Object.assign(new Error("conflict"), { $metadata: { httpStatusCode: 409 } }));
  await assert.rejects(store.read(profile, "bank", signal));
  assert.equal(await store.write(profile, "bank", 0, "{}", signal), false);
  fail(Object.assign(new Error("unavailable"), { $metadata: { httpStatusCode: 503 } }));
  await assert.rejects(store.write(profile, "bank", 0, "{}", signal));
});
