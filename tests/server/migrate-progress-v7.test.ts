import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { loadCourse } from "../../scripts/lib/course.ts";
import { legacySignatureAliases, migrateProgressDocument } from "../../scripts/lib/migrate-progress-v7.ts";
import { formatReport, migrateDirectory } from "../../scripts/lib/migrate-progress-v7-batch.ts";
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

test("resets only the three known old exam signatures and preserves other signatures in the course slot", () => {
  const raw = {
    revision: 2,
    records: {
      "S23-1": { signature: sig("S23-1"), record: { firstSeen: "2026-12-01", practiceCount: 1, syncReviewedAt: 500 } },
      "G1-10": { signature: "possible-uploaded-bank", record: { firstSeen: "2026-11-30" } },
      "S25-1": { signature: "S25-1-4e04dd19", record: { firstSeen: "2026-12-01" } },
      "S25-16": { signature: "S25-16-1ad2fada", record: { firstSeen: "2026-12-01" } },
      "S25-19": { signature: "S25-19-a0e2e505", record: { firstSeen: "2026-12-01" } }
    }
  };
  const result = migrateProgressDocument(raw, bank);
  assert.equal(result.status, "migrated");
  assert.deepEqual(Object.keys(result.document.records), ["S23-1", "G1-10"]);
  assert.equal(result.stats.unmatchedCourseRecordsKept, 1);
  assert.equal(result.stats.resetCourseRecords, 3);

  const uploaded = { "S25-1": { signature: "uploaded-question", record: { practiceCount: 7 } } };
  const sameSlot = migrateProgressDocument({ revision: 1, records: uploaded }, bank);
  assert.equal(sameSlot.status, "unchanged");
  assert.deepEqual(Object.entries(sameSlot.document.records), Object.entries(uploaded));
  assert.equal(sameSlot.stats.unmatchedCourseRecordsKept, 1);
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
  const corruptPath = progressObjectKey("b".repeat(64), bank.id);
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
  return { mainPath, customPath, corruptPath, mainBefore };
}

test("migrateDirectory respects dry-run by default, writes on --apply, preserves custom banks, and reports corrupt files", t => {
  const sourceDir = tempDir(t);
  const outDir = tempDir(t);
  const { mainPath, customPath, corruptPath, mainBefore } = writeFixtureFiles(sourceDir);

  const dry = migrateDirectory({ sourceDir, outDir, apply: false, bank });
  assert.equal(dry.mode, "dry-run");
  assert.deepEqual([dry.scanned, dry.migrated, dry.otherBankObjects, dry.corrupt.length], [3, 2, 1, 1]);
  assert.equal(readFileSync(path.join(sourceDir, mainPath), "utf8"), mainBefore);
  assert.throws(() => readFileSync(path.join(outDir, mainPath), "utf8"));

  const applied = migrateDirectory({ sourceDir, outDir, apply: true, bank });
  assert.equal(applied.mode, "apply");
  assert.equal(applied.migrated, 0);
  assert.ok(formatReport(applied).includes(`Corrupt (Invalid JSON): ${corruptPath}`));
  assert.throws(() => readFileSync(path.join(outDir, mainPath), "utf8"));
  assert.throws(() => readFileSync(path.join(outDir, customPath), "utf8"));
  assert.equal(readFileSync(path.join(sourceDir, mainPath), "utf8"), mainBefore);

  rmSync(path.join(sourceDir, corruptPath));
  const retry = migrateDirectory({ sourceDir, outDir, apply: true, bank });
  assert.equal(retry.migrated, 2);
  const migratedCustom = JSON.parse(readFileSync(path.join(outDir, customPath), "utf8")) as ProgressDocument;
  assert.ok(migratedCustom.records["CUSTOM-1"]);
  assert.equal(migratedCustom.reviewSettings?.days, 4);
  assert.match(formatReport(applied), /Preflight blocked all writes/);
});
