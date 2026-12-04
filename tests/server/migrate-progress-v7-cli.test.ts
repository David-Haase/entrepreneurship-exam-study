import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { loadCourse } from "../../scripts/lib/course.ts";
import { questionSignatures } from "../../src/client/core/fingerprint.ts";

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
  const corruptInput = path.join(directory, "broken.json");
  writeFileSync(corruptInput, "{ missing");

  for (const flags of [[], ["--apply"]]) {
    const result = cli(["--source-dir", directory, ...flags]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /corrupt: 1/);
    assert.equal(readFileSync(corruptInput, "utf8"), "{ missing");
  }
});
