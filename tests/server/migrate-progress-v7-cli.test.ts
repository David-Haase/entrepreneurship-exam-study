import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { loadCourse } from "../../scripts/lib/course.ts";
import { questionSignatures } from "../../src/client/core/fingerprint.ts";
import { progressObjectKey } from "../../src/server/progress/s3-store.ts";

const { bank } = loadCourse();
const oldSignature = "G11-49-7839eddc";
const reviewSettings = { mode: "fixed", days: 7, retry: false, updatedAt: 123 };
const sampling = { sampling: { enabled: false, updatedAt: 456 }, examSamples: { enabled: true, updatedAt: 0 } };
const legacyRecords = {
  "G11-49": { signature: oldSignature, record: { recallAttempts: 2, stage: 1 } },
  "S25-1": { signature: "S25-1-4e04dd19", record: { recallAttempts: 1 } },
  "@study/review-settings": { signature: "study-review-settings/v1", record: reviewSettings },
  "@study/scenario-samples": { signature: "study-scenario-samples/v1", record: sampling }
};

function cli(args: string[]) {
  return spawnSync(process.execPath, ["scripts/migrate-progress-v7.ts", ...args], { encoding: "utf8" });
}

function temporaryDirectory(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "migrate-v7-cli-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function backupPaths(t: TestContext, inputJson: string) {
  const directory = temporaryDirectory(t);
  const input = path.join(directory, "study-progress.json");
  const output = path.join(directory, "study-progress-v7.json");
  writeFileSync(input, inputJson);
  return { input, output };
}

function writeSnapshotObject(root: string, key: string, inputJson: string): string {
  const file = path.join(root, key);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, inputJson);
  return file;
}

test("the backup command preserves review settings, sampling, and unchanged course records", t => {
  const backup = JSON.stringify({ schemaVersion: 1, bank: bank.id, records: legacyRecords });
  const { input, output } = backupPaths(t, backup);
  const result = cli(["--backup", input, "--out-file", output]);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), {
    schemaVersion: 1,
    bank: bank.id,
    records: {
      "G11-49": {
        signature: questionSignatures(bank.questions)["G11-49"],
        record: { recallAttempts: 2, practiceCount: 2 }
      }
    },
    reviewSettings,
    sampling
  });
  assert.equal(readFileSync(input, "utf8"), backup);
});

test("the backup command keeps custom-bank records and their signatures", t => {
  const customBankId = "custom-bank";
  const backup = JSON.stringify({ schemaVersion: 1, bank: customBankId, records: legacyRecords });
  const { input, output } = backupPaths(t, backup);
  const result = cli(["--backup", input, "--out-file", output]);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), {
    schemaVersion: 1,
    bank: customBankId,
    records: {
      "G11-49": { signature: oldSignature, record: { recallAttempts: 2, practiceCount: 2 } },
      "S25-1": { signature: "S25-1-4e04dd19", record: { recallAttempts: 1, practiceCount: 1 } }
    },
    reviewSettings,
    sampling
  });
});

test("the backup command refuses existing files, including its input", t => {
  const backup = JSON.stringify({ schemaVersion: 1, bank: bank.id, records: legacyRecords });
  const { input, output } = backupPaths(t, backup);
  writeFileSync(output, "existing");

  for (const destination of [input, output]) {
    const result = cli(["--backup", input, "--out-file", destination]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already exists/i);
  }
  assert.equal(readFileSync(input, "utf8"), backup);
  assert.equal(readFileSync(output, "utf8"), "existing");
});

test("the backup command rejects invalid input and requires an explicit output file", t => {
  const { input, output } = backupPaths(t, '{"schemaVersion":1,"records":{}}');

  const missingOutput = cli(["--backup", input]);
  assert.equal(missingOutput.status, 2);
  assert.match(missingOutput.stderr, /--backup <file> --out-file <new file>/);

  const result = cli(["--backup", input, "--out-file", output]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid progress backup/i);
  assert.equal(existsSync(output), false);
});

test("a batch exits unsuccessfully when it reports corrupt documents", t => {
  const directory = temporaryDirectory(t);
  const corruptInput = writeSnapshotObject(directory, progressObjectKey("a".repeat(64), bank.id), "{ missing");

  for (const flags of [[], ["--apply"]]) {
    const result = cli(["--source-dir", directory, ...flags]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /corrupt: 1/);
    assert.equal(readFileSync(corruptInput, "utf8"), "{ missing");
  }
});

test("the CLI preserves custom signatures from either snapshot root and can dry-run the result", t => {
  const directory = temporaryDirectory(t);
  const snapshot = path.join(directory, "before");
  const profile = "a".repeat(64);
  const key = progressObjectKey(profile, "Études 📝");
  const input = JSON.stringify({ revision: 1, records: { CUSTOM: { signature: "from-v6", record: { stage: 1 } } } });
  const file = writeSnapshotObject(snapshot, key, input);
  const roots = [snapshot, path.join(snapshot, "profiles")];

  for (const [index, root] of roots.entries()) {
    const output = path.join(directory, `after-${String(index)}`);
    const apply = cli(["--source-dir", root, "--out-dir", output, "--apply"]);
    assert.equal(apply.status, 0, apply.stderr);
    assert.match(apply.stdout, /scanned: 1 .*other-bank: 1/i);
    const migratedFile = path.join(output, path.relative(root, file));
    assert.deepEqual(JSON.parse(readFileSync(migratedFile, "utf8")), {
      revision: 2,
      records: { CUSTOM: { signature: "from-v6", record: {} } }
    });
    const rerun = cli(["--source-dir", output]);
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.match(rerun.stdout, /migrated: 0, unchanged: 1/);
  }
  assert.equal(readFileSync(file, "utf8"), input);
});

test("malformed object paths block the entire CLI apply batch", t => {
  const directory = temporaryDirectory(t);
  const snapshot = path.join(directory, "before");
  const validKey = progressObjectKey("a".repeat(64), bank.id);
  const validInput = JSON.stringify({ revision: 1, records: legacyRecords });
  const validFile = writeSnapshotObject(snapshot, validKey, validInput);
  const invalidKeys = [
    `archive/${validKey}`,
    `profiles/${"C".repeat(64)}/dQ.json`,
    `profiles/${"b".repeat(64)}/dR.json`, // Noncanonical encoding of "u".
    `profiles/${"b".repeat(64)}/_w.json`, // Invalid UTF-8.
    `profiles/${"b".repeat(64)}/IA.json` // A blank bank ID.
  ];
  for (const key of invalidKeys) writeSnapshotObject(snapshot, key, validInput);

  const output = path.join(directory, "after");
  for (const outputFlags of [[], ["--out-dir", output]]) {
    const apply = cli(["--source-dir", snapshot, "--apply", ...outputFlags]);
    assert.equal(apply.status, 1, apply.stderr);
    assert.match(apply.stdout, /migrated: 0, unchanged: 0, conflicts: 0, corrupt: 5/);
    for (const key of invalidKeys) assert.ok(apply.stdout.includes(key));
    assert.equal(readFileSync(validFile, "utf8"), validInput);
    assert.equal(existsSync(output), false);
  }
});

test("the CLI refuses a snapshot object that is a symbolic link", t => {
  const directory = temporaryDirectory(t);
  const contents = JSON.stringify({ revision: 1, records: legacyRecords });
  const externalDocument = writeSnapshotObject(directory, "external.json", contents);
  const snapshot = path.join(directory, "before");
  const linkedPath = path.join(snapshot, progressObjectKey("a".repeat(64), bank.id));
  mkdirSync(path.dirname(linkedPath), { recursive: true });
  symlinkSync(externalDocument, linkedPath);

  const result = cli(["--source-dir", snapshot, "--apply"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /snapshot contains a symbolic link/i);
  assert.equal(readFileSync(externalDocument, "utf8"), contents);
});

test("the CLI reports a custom profile that cannot be read as v7 and leaves it in place", t => {
  const directory = temporaryDirectory(t);
  const key = progressObjectKey("a".repeat(64), "custom");
  const contents = JSON.stringify({ revision: 1, records: { toString: { signature: "legacy", record: {} } } });
  const input = writeSnapshotObject(directory, key, contents);
  const result = cli(["--source-dir", directory, "--apply"]);

  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stdout.includes(`Corrupt (Invalid saved progress): ${key}`));
  assert.equal(readFileSync(input, "utf8"), contents);
});

test("a profile migrated to the highest safe revision still dry-runs unchanged", t => {
  const directory = temporaryDirectory(t);
  const input = writeSnapshotObject(
    directory,
    progressObjectKey("a".repeat(64), "custom"),
    JSON.stringify({
      revision: Number.MAX_SAFE_INTEGER - 1,
      records: { CUSTOM: { signature: "s", record: { stage: 1 } } }
    })
  );

  const apply = cli(["--source-dir", directory, "--apply"]);
  assert.equal(apply.status, 0, apply.stderr);
  assert.deepEqual(JSON.parse(readFileSync(input, "utf8")), {
    revision: Number.MAX_SAFE_INTEGER,
    records: { CUSTOM: { signature: "s", record: {} } }
  });
  const rerun = cli(["--source-dir", directory]);
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.match(rerun.stdout, /migrated: 0, unchanged: 1/);
});
