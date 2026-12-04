import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test, { type TestContext } from "node:test";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { loadCourse } from "../../scripts/lib/course.ts";
import { migrateS3Bucket } from "../../scripts/lib/migrate-progress-v7-batch.ts";
import { questionSignatures } from "../../src/client/core/fingerprint.ts";
import { progressObjectKey } from "../../src/server/progress/s3-store.ts";
import type { ProgressDocument } from "../../src/shared/progress.ts";

const { bank } = loadCourse();
const signatures = questionSignatures(bank.questions);

interface MockObject {
  body: string;
  etag: string;
}

interface MockPut {
  Key: string;
  IfMatch: string | undefined;
  Body: string;
}

function handleListCommand(command: ListObjectsV2Command, objects: ReadonlyMap<string, MockObject>) {
  const all = [...objects.keys()].filter(key => key.startsWith(command.input.Prefix ?? "")).sort();
  const start = command.input.ContinuationToken ? Number(command.input.ContinuationToken) : 0;
  const slice = all.slice(start, start + 2);
  const next = start + 2 < all.length ? String(start + 2) : undefined;
  return {
    Contents: slice.map(Key => ({ Key })),
    IsTruncated: next !== undefined,
    ...(next !== undefined && { NextContinuationToken: next })
  };
}

function handleGetCommand(command: GetObjectCommand, objects: ReadonlyMap<string, MockObject>) {
  const stored = objects.get(command.input.Key ?? "");
  assert.ok(stored, `missing mock object ${String(command.input.Key)}`);
  return {
    Body: { transformToString: () => Promise.resolve(stored.body) },
    ETag: stored.etag
  };
}

function handlePutCommand(
  command: PutObjectCommand,
  objects: Map<string, MockObject>,
  puts: MockPut[],
  conflictKeys: ReadonlySet<string>
) {
  const key = command.input.Key ?? "";
  assert.equal(typeof command.input.Body, "string");
  const body = command.input.Body as string;
  puts.push({ Key: key, IfMatch: command.input.IfMatch, Body: body });
  if (conflictKeys.has(key) || command.input.IfMatch !== objects.get(key)?.etag) {
    return Promise.reject(Object.assign(new Error("precondition"), { $metadata: { httpStatusCode: 412 } }));
  }
  objects.set(key, { body, etag: `next-${String(puts.length)}` });
  return Promise.resolve({});
}

function mockMigrationS3(
  t: TestContext,
  initial: Record<string, MockObject>,
  conflictKeys: ReadonlySet<string> = new Set()
) {
  const objects = new Map(Object.entries(initial));
  const puts: MockPut[] = [];
  const interruptedPuts = new Set<string>();
  t.mock.method(S3Client.prototype, "send", (command: unknown) => {
    if (command instanceof ListObjectsV2Command) return Promise.resolve(handleListCommand(command, objects));
    if (command instanceof GetObjectCommand) return Promise.resolve(handleGetCommand(command, objects));
    assert.ok(command instanceof PutObjectCommand);
    if (interruptedPuts.has(command.input.Key ?? "")) return Promise.reject(new Error("network interrupted"));
    return handlePutCommand(command, objects, puts, conflictKeys);
  });
  return { objects, puts, interruptedPuts };
}

const dirtyDoc = JSON.stringify({
  revision: 1,
  records: { "G11-49": { signature: "G11-49-7839eddc", record: { firstSeen: "2026-12-01", stage: 1 } } }
});

test("migrateS3Bucket preflights every page and sends IfMatch when no objects are corrupt", async t => {
  const mainKey = (p: string) => progressObjectKey(p.repeat(64), bank.id);
  const unchangedDoc = JSON.stringify({
    revision: 2,
    records: {
      "S23-1": {
        signature: signatures["S23-1"],
        record: { firstSeen: "2026-12-01", practiceCount: 1, syncReviewedAt: 10 }
      }
    }
  });
  const initial = {
    [mainKey("a")]: { body: unchangedDoc, etag: '"e1"' },
    [mainKey("b")]: { body: dirtyDoc, etag: '"e2"' },
    [mainKey("c")]: { body: dirtyDoc, etag: '"e3"' },
    [mainKey("d")]: { body: '{"revision":0,"records":{}}', etag: '"e4"' },
    "profiles/readme.txt": { body: "ignore me", etag: '"e5"' }
  };
  const { puts, objects } = mockMigrationS3(t, initial, new Set([mainKey("c")]));
  const client = new S3Client({ region: "eu-north-1" });

  const dry = await migrateS3Bucket({ client, bucket: "test-bucket", apply: false, bank });
  assert.deepEqual([dry.scanned, dry.migrated, dry.unchanged, dry.corrupt.length, puts.length], [4, 2, 1, 1, 0]);

  const corrupt = await migrateS3Bucket({ client, bucket: "test-bucket", apply: true, bank });
  assert.deepEqual([corrupt.scanned, corrupt.migrated, corrupt.unchanged, corrupt.corrupt.length], [4, 0, 1, 1]);
  assert.equal(puts.length, 0);
  assert.equal(objects.get(mainKey("b"))?.body, dirtyDoc);
  objects.delete(mainKey("d"));

  const applied = await migrateS3Bucket({ client, bucket: "test-bucket", apply: true, bank });
  assert.deepEqual([applied.scanned, applied.migrated, applied.unchanged, applied.corrupt.length], [3, 1, 1, 0]);
  assert.deepEqual(applied.conflicts, [mainKey("c")]);
  assert.equal(puts.length, 2);
  assert.deepEqual([puts[0]?.Key, puts[0]?.IfMatch], [mainKey("b"), '"e2"']);
  const written = JSON.parse(objects.get(mainKey("b"))?.body ?? "{}") as ProgressDocument;
  assert.equal(written.records["G11-49"]?.signature, "G11-49-1d05247c");
  assert.ok(mainKey("b").endsWith(`/${Buffer.from(bank.id, "utf8").toString("base64url")}.json`));

  const invalidKey = `profiles/${"f".repeat(64)}/dR.json`;
  objects.set(invalidKey, { body: dirtyDoc, etag: '"bad-key"' });
  const blocked = await migrateS3Bucket({ client, bucket: "test-bucket", apply: true, bank });
  assert.deepEqual([blocked.scanned, blocked.migrated, puts.length], [4, 0, 2]);
  assert.deepEqual(
    blocked.corrupt.map(item => item.key),
    [invalidKey]
  );
});

test("migrateS3Bucket can resume an interrupted write without rewriting the converted profile", async t => {
  const first = progressObjectKey("a".repeat(64), bank.id);
  const second = progressObjectKey("b".repeat(64), bank.id);
  const { puts, objects, interruptedPuts } = mockMigrationS3(t, {
    [first]: { body: dirtyDoc, etag: '"first"' },
    [second]: { body: dirtyDoc, etag: '"second"' }
  });
  const options = { client: new S3Client({ region: "eu-north-1" }), bucket: "test-bucket", apply: true, bank };

  interruptedPuts.add(second);
  await assert.rejects(() => migrateS3Bucket(options), /network interrupted/);
  const firstAfterInterrupt = objects.get(first);
  assert.notEqual(firstAfterInterrupt?.body, dirtyDoc);
  assert.equal(objects.get(second)?.body, dirtyDoc);

  interruptedPuts.clear();
  const retry = await migrateS3Bucket(options);
  assert.deepEqual([retry.migrated, retry.unchanged, retry.conflicts.length], [1, 1, 0]);
  assert.equal(objects.get(first), firstAfterInterrupt);
  assert.deepEqual(
    puts.map(put => [put.Key, put.IfMatch]),
    [
      [first, '"first"'],
      [second, '"second"']
    ]
  );
  const finalDryRun = await migrateS3Bucket({ ...options, apply: false });
  assert.deepEqual([finalDryRun.migrated, finalDryRun.unchanged, finalDryRun.corrupt.length], [0, 2, 0]);
});
