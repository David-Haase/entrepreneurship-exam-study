import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { loadCourse } from "../../scripts/lib/course.ts";
import { legacySignatureAliases, migrateProgressDocument } from "../../scripts/lib/migrate-progress-v7.ts";
import { formatReport, migrateDirectory, migrateS3Bucket } from "../../scripts/migrate-progress-v7.ts";
import { questionSignatures } from "../../src/client/core/fingerprint.ts";
import { progressObjectKey } from "../../src/server/progress/s3-store.ts";
import type { ProgressDocument } from "../../src/shared/progress.ts";

const { bank } = loadCourse();
const signatures = questionSignatures(bank.questions);
const sig = (id: string): string => {
  const value = signatures[id];
  assert.ok(value, `missing signature for ${id}`);
  return value;
};

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "migrate-v7-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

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
  t.mock.method(S3Client.prototype, "send", (command: unknown) => {
    if (command instanceof ListObjectsV2Command) return Promise.resolve(handleListCommand(command, objects));
    if (command instanceof GetObjectCommand) return Promise.resolve(handleGetCommand(command, objects));
    assert.ok(command instanceof PutObjectCommand);
    return handlePutCommand(command, objects, puts, conflictKeys);
  });
  return { objects, puts };
}

test("remaps all 7 historical signature aliases to the current bank and is idempotent", () => {
  const aliasEntries = Object.entries(legacySignatureAliases).map(([oldSig, newSig]): [string, unknown] => {
    const id = oldSig.slice(0, oldSig.lastIndexOf("-"));
    assert.equal(sig(id), newSig, `${id} alias must match current bank signature`);
    return [id, { signature: oldSig, record: { firstSeen: "2026-12-01", practiceCount: 1, syncReviewedAt: 1000 } }];
  });
  const raw = { revision: 4, records: Object.fromEntries(aliasEntries) };
  const first = migrateProgressDocument(raw, bank);
  assert.equal(first.status, "migrated");
  assert.equal(first.document.revision, 5);
  assert.equal(first.stats.remappedAliases, 7);
  assert.equal(first.stats.keptRecords, 7);
  for (const [oldSig, newSig] of Object.entries(legacySignatureAliases)) {
    const id = oldSig.slice(0, oldSig.lastIndexOf("-"));
    assert.equal(first.document.records[id]?.signature, newSig);
  }
  const second = migrateProgressDocument(first.document, bank);
  assert.equal(second.status, "unchanged");
  assert.equal(JSON.stringify(second.document), JSON.stringify(first.document));
});

test("drops retired ids and mismatched signatures while keeping valid records", () => {
  const raw = {
    revision: 2,
    records: {
      "S23-1": { signature: sig("S23-1"), record: { firstSeen: "2026-12-01", practiceCount: 1, syncReviewedAt: 500 } },
      "RETIRED-99": { signature: "RETIRED-99-deadbeef", record: { firstSeen: "2026-11-30" } },
      "S25-1": { signature: "S25-1-4e04dd19", record: { firstSeen: "2026-12-01" } },
      "S25-16": { signature: "S25-16-1ad2fada", record: { firstSeen: "2026-12-01" } },
      "S25-19": { signature: "S25-19-a0e2e505", record: { firstSeen: "2026-12-01" } }
    }
  };
  const result = migrateProgressDocument(raw, bank);
  assert.equal(result.status, "migrated");
  assert.deepEqual(Object.keys(result.document.records), ["S23-1"]);
  assert.equal(result.stats.droppedUnknownOrRetired, 1);
  assert.equal(result.stats.droppedSignatureMismatch, 3);
});

test("extracts @study/* pseudo-records into top-level fields and merges with existing top-level settings", () => {
  const olderSettings = { mode: "fixed" as const, days: 3, retry: true, updatedAt: 100 };
  const newerSettings = { mode: "growing" as const, days: 14, retry: false, updatedAt: 200 };
  const raw = {
    revision: 3,
    reviewSettings: olderSettings,
    sampling: {
      sampling: { enabled: true, updatedAt: 150 },
      examSamples: { enabled: false, updatedAt: 300 }
    },
    records: {
      "@study/review-settings": { signature: "study-review-settings/v1", record: newerSettings },
      "@study/scenario-samples": {
        signature: "study-scenario-samples/v1",
        record: {
          sampling: { enabled: false, updatedAt: 150 },
          examSamples: { enabled: true, updatedAt: 250 }
        }
      },
      "@study/unknown": { signature: "old", record: {} }
    }
  };
  const first = migrateProgressDocument(raw, bank);
  assert.equal(first.status, "migrated");
  assert.equal(first.stats.removedPseudoRecords, 3);
  assert.equal(first.stats.extractedReviewSettings, true);
  assert.equal(first.stats.extractedSampling, true);
  assert.deepEqual(Object.keys(first.document.records), []);
  assert.deepEqual(first.document.reviewSettings, newerSettings);
  assert.deepEqual(first.document.sampling, {
    sampling: { enabled: false, updatedAt: 150 },
    examSamples: { enabled: false, updatedAt: 300 }
  });
  const second = migrateProgressDocument(first.document, bank);
  assert.equal(second.status, "unchanged");
  assert.equal(JSON.stringify(second.document), JSON.stringify(first.document));
});

test("backfills practiceCount, everIncorrect, syncReviewedAt, syncParkedAt and strips legacy fields", () => {
  const reviewedIso = "2026-12-02T09:30:00.000Z";
  const parkedIso = "2026-12-02T11:15:00.000Z";
  const raw = {
    revision: 1,
    records: {
      "S23-1": {
        signature: sig("S23-1"),
        record: {
          firstSeenDay: "2026-12-01",
          lastReviewed: "2026-12-02",
          lastReviewedAt: reviewedIso,
          stage: 2,
          recordedPractices: 4,
          hadIncorrectAnswer: true,
          recallAttempts: 2,
          recallCorrect: 1,
          lastResult: "correct"
        }
      },
      "S23-2": {
        signature: sig("S23-2"),
        record: {
          firstSeen: "2026-12-01",
          attempts: 3,
          incorrectCount: 1,
          parked: true,
          parkedAt: parkedIso
        }
      },
      "S23-3": {
        signature: sig("S23-3"),
        record: {
          firstSeen: "2026-12-01",
          recallAttempts: 1,
          recallCorrect: 0,
          lastResult: "needs-review",
          syncReviewedAt: 123456
        }
      }
    }
  };
  const first = migrateProgressDocument(raw, bank);
  assert.equal(first.status, "migrated");
  assert.deepEqual(first.document.records["S23-1"]?.record, {
    firstSeen: "2026-12-01",
    lastReviewed: "2026-12-02",
    recallAttempts: 2,
    recallCorrect: 1,
    practiceCount: 4,
    syncReviewedAt: Date.parse(reviewedIso),
    lastResult: "correct",
    everIncorrect: true
  });
  assert.deepEqual(first.document.records["S23-2"]?.record, {
    firstSeen: "2026-12-01",
    practiceCount: 3,
    syncReviewedAt: Date.parse("2026-12-01"),
    syncParkedAt: Date.parse(parkedIso),
    parked: true,
    everIncorrect: true
  });
  assert.equal(first.document.records["S23-3"]?.record["everIncorrect"], undefined);
  assert.equal(first.document.records["S23-3"]?.record["practiceCount"], 1);
  assert.equal(first.stats.backfilledPracticeCount, 3);
  assert.equal(first.stats.backfilledEverIncorrect, 2);
  assert.equal(first.stats.backfilledSyncReviewedAt, 2);
  assert.equal(first.stats.backfilledSyncParkedAt, 1);
  assert.ok(first.stats.strippedLegacyFields >= 7);

  const second = migrateProgressDocument(first.document, bank);
  assert.equal(second.status, "unchanged");
  assert.equal(JSON.stringify(second.document), JSON.stringify(first.document));
});

test("a migration re-run keeps a v7 count when two devices recorded activity offline", () => {
  const current: ProgressDocument = {
    revision: 3,
    records: {
      "S23-1": {
        signature: sig("S23-1"),
        record: {
          firstSeen: "2026-12-01",
          lastReviewed: "2026-12-01",
          recallAttempts: 1,
          practiceCount: 1,
          syncReviewedAt: Date.parse("2026-12-01T10:00:00Z"),
          activityByDay: { "2026-12-01": { "first-device": "new", "second-device": "new" } }
        }
      }
    }
  };

  const result = migrateProgressDocument(current, bank);
  assert.equal(result.status, "unchanged");
  assert.equal(JSON.stringify(result.document), JSON.stringify(current));
  assert.equal(result.stats.backfilledPracticeCount, 0);
});

function writeFixtureFiles(sourceDir: string) {
  const profile = "a".repeat(64);
  const mainPath = progressObjectKey(profile, bank.id);
  const customPath = progressObjectKey(profile, "custom-course-bank");
  const corruptPath = "profiles/corrupt.json";
  const mainBefore = JSON.stringify({
    revision: 1,
    records: { "S23-1": { signature: sig("S23-1"), record: { firstSeen: "2026-12-01", stage: 1 } } }
  });
  const customBefore = JSON.stringify({
    revision: 1,
    records: {
      "CUSTOM-1": { signature: "c1", record: { firstSeen: "2026-12-01", stage: 2 } },
      "@study/review-settings": {
        signature: "study-review-settings/v1",
        record: { mode: "fixed", days: 4, retry: true, updatedAt: 50 }
      }
    }
  });
  for (const [rel, body] of [
    [mainPath, mainBefore],
    [customPath, customBefore],
    [corruptPath, "{ broken"]
  ] as const) {
    mkdirSync(path.dirname(path.join(sourceDir, rel)), { recursive: true });
    writeFileSync(path.join(sourceDir, rel), body);
  }
  return { mainPath, customPath, mainBefore };
}

test("migrateDirectory respects dry-run by default, writes on --apply, preserves custom banks, and reports corrupt files", t => {
  const sourceDir = tempDir(t);
  const outDir = tempDir(t);
  const { mainPath, customPath, mainBefore } = writeFixtureFiles(sourceDir);

  const dry = migrateDirectory({ sourceDir, outDir, apply: false, bank });
  assert.equal(dry.mode, "dry-run");
  assert.deepEqual([dry.scanned, dry.migrated, dry.otherBankObjects, dry.corrupt.length], [3, 2, 1, 1]);
  assert.equal(readFileSync(path.join(sourceDir, mainPath), "utf8"), mainBefore);
  assert.throws(() => readFileSync(path.join(outDir, mainPath), "utf8"));

  const applied = migrateDirectory({ sourceDir, outDir, apply: true, bank });
  assert.equal(applied.mode, "apply");
  assert.equal(applied.migrated, 2);
  const migratedCustom = JSON.parse(readFileSync(path.join(outDir, customPath), "utf8")) as ProgressDocument;
  assert.ok(migratedCustom.records["CUSTOM-1"]);
  assert.equal(migratedCustom.reviewSettings?.days, 4);
  assert.match(formatReport(applied), /Mode: apply/);
  assert.match(formatReport(applied), /Corrupt \(Invalid JSON\): profiles\/corrupt\.json/);
});

test("migrateS3Bucket paginates, skips writes on dry-run, sends IfMatch on apply, and survives conflicts and corrupt docs", async t => {
  const mainKey = (p: string) => progressObjectKey(p.repeat(64), bank.id);
  const unchangedDoc = JSON.stringify({
    revision: 2,
    records: {
      "S23-1": { signature: sig("S23-1"), record: { firstSeen: "2026-12-01", practiceCount: 1, syncReviewedAt: 10 } }
    }
  });
  const dirtyDoc = JSON.stringify({
    revision: 1,
    records: { "G11-49": { signature: "G11-49-7839eddc", record: { firstSeen: "2026-12-01", stage: 1 } } }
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

  const applied = await migrateS3Bucket({ client, bucket: "test-bucket", apply: true, bank });
  assert.deepEqual([applied.scanned, applied.migrated, applied.unchanged, applied.corrupt.length], [4, 1, 1, 1]);
  assert.deepEqual(applied.conflicts, [mainKey("c")]);
  assert.equal(puts.length, 2);
  assert.deepEqual([puts[0]?.Key, puts[0]?.IfMatch], [mainKey("b"), '"e2"']);
  const written = JSON.parse(objects.get(mainKey("b"))?.body ?? "{}") as ProgressDocument;
  assert.equal(written.records["G11-49"]?.signature, "G11-49-1d05247c");
  assert.ok(mainKey("b").endsWith(`/${Buffer.from(bank.id, "utf8").toString("base64url")}.json`));
});
