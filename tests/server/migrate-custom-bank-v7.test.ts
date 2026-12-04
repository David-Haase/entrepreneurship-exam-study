import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { decodeBank } from "../../src/client/core/bank-schema.ts";
import { bankIdentity, questionSignatures } from "../../src/client/core/fingerprint.ts";
import { testBank } from "../unit/fakes.ts";

function bankFiles(t: TestContext, source: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "migrate-bank-v7-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const input = path.join(dir, "saved-questions.json");
  writeFileSync(input, source);
  return { input, output: path.join(dir, "converted-questions.json") };
}

function convert(input: string, output: string, args: readonly string[] = []) {
  return spawnSync(process.execPath, ["scripts/migrate-custom-bank-v7.ts", input, output, ...args], {
    encoding: "utf8"
  });
}

test("offline bank conversion keeps identity, question signatures, and the original file", t => {
  const original = JSON.stringify({
    ...testBank,
    title: "My bank",
    lectureNames: { "1": "Intro" },
    figureFallbacks: {}
  });
  const { input, output } = bankFiles(t, original);
  const result = convert(input, output);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Removed bank metadata: title, lectureNames, figureFallbacks/);
  const decoded = decodeBank(JSON.parse(readFileSync(output, "utf8")));
  assert.ok(decoded.ok);
  assert.deepEqual(decoded.value, testBank);
  assert.deepEqual(questionSignatures(decoded.value.questions), questionSignatures(testBank.questions));
  assert.equal(readFileSync(input, "utf8"), original);

  assert.match(convert(input, output).stderr, /already exists/i);
  assert.match(convert(input, input).stderr, /already exists/i);
});

test("the offline converter leaves earlier question fields for manual resolution", t => {
  const original = JSON.stringify({
    ...testBank,
    title: "My bank",
    questions: [{ ...testBank.questions[0], extraField: true }]
  });
  const { input, output } = bankFiles(t, original);
  const result = convert(input, output);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Q1: unexpected field "extraField"/);
  assert.equal(existsSync(output), false);
  assert.equal(readFileSync(input, "utf8"), original);
});

test("paired offline conversion keeps a disputed card ungraded and remaps its exact progress signature", t => {
  const [first, second] = testBank.questions;
  assert.ok(first && second);
  const { id } = first;
  const question = { ...first, disputed: true, disputeNote: "Older feedback about the choice." };
  const original = JSON.stringify({ ...testBank, title: "My bank", questions: [question, second] });
  const { input, output } = bankFiles(t, original);
  const backup = path.join(path.dirname(input), "study-progress.json");
  const outProgress = path.join(path.dirname(input), "study-progress-v7.json");
  const review = { mode: "fixed", days: 5, retry: false, updatedAt: 123 };
  const backupText = JSON.stringify({
    schemaVersion: 1,
    bank: testBank.id,
    records: {
      [id]: { signature: bankIdentity({ id, question }), record: { parked: true, practiceCount: 2 } },
      [second.id]: { signature: "unmatched", record: { recallCorrect: 1 } },
      "@study/review-settings": { signature: "study-review-settings/v1", record: review }
    }
  });
  writeFileSync(backup, backupText);

  const refused = convert(input, output);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Include the v6 progress backup or browser profile/);
  assert.equal(existsSync(output), false);

  const result = convert(input, output, ["--progress-backup", backup, "--out-progress", outProgress]);
  assert.equal(result.status, 0, result.stderr);
  const converted = decodeBank(JSON.parse(readFileSync(output, "utf8")));
  assert.ok(converted.ok);
  assert.deepEqual(converted.value.questions, [
    { ...first, ungraded: true, explanation: `${first.explanation}\n\n${question.disputeNote}` },
    second
  ]);
  assert.deepEqual(JSON.parse(readFileSync(outProgress, "utf8")), {
    schemaVersion: 1,
    bank: testBank.id,
    records: {
      [id]: {
        signature: questionSignatures(converted.value.questions)[id],
        record: { parked: true, practiceCount: 2 }
      },
      [second.id]: { signature: "unmatched", record: { recallCorrect: 1 } }
    },
    reviewSettings: review
  });
  assert.equal(readFileSync(input, "utf8"), original);
  assert.equal(readFileSync(backup, "utf8"), backupText);
});

test("an offline browser profile remaps lecture titles, a false dispute flag, and unused dispute notes", t => {
  const [first, second] = testBank.questions;
  assert.ok(first && second);
  const earlierQuestions = [
    { ...first, lectureTitle: "Unused title", disputed: false, disputeNote: "Hidden note" },
    { ...second, disputeNote: "Another hidden note" }
  ];
  const savedBank = { ...testBank, title: "My bank", questions: earlierQuestions };
  const { input, output } = bankFiles(t, JSON.stringify(savedBank));
  const backup = path.join(path.dirname(input), "stored-progress.json");
  const outProgress = path.join(path.dirname(input), "study-progress-v7.json");
  const review = { mode: "fixed", days: 7, retry: false, updatedAt: 123 };
  const records = { [first.id]: { parked: true }, [second.id]: { practiceCount: 2 } };
  const stored = { records, reviewSettings: review, questionSignatures: questionSignatures(earlierQuestions) };
  const args = ["--progress-backup", backup, "--out-progress", outProgress];

  writeFileSync(backup, JSON.stringify({ ...stored, bankRevision: "other-revision" }));
  const mismatched = convert(input, output, args);
  assert.equal(mismatched.status, 1);
  assert.match(mismatched.stderr, /does not match the saved bank revision/);
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(outProgress), false);

  const originalProgress = JSON.stringify({ ...stored, bankRevision: bankIdentity(savedBank) });
  writeFileSync(backup, originalProgress);
  const result = convert(input, output, args);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), { ...testBank, questions: [first, second] });
  const signatures = questionSignatures([first, second]);
  assert.deepEqual(JSON.parse(readFileSync(outProgress, "utf8")), {
    schemaVersion: 1,
    bank: testBank.id,
    records: {
      [first.id]: { signature: signatures[first.id], record: records[first.id] },
      [second.id]: { signature: signatures[second.id], record: records[second.id] }
    },
    reviewSettings: review
  });
  assert.equal(readFileSync(backup, "utf8"), originalProgress);
});
