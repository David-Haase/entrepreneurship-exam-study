import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { courseProblems, loadCourse } from "../../scripts/lib/course.ts";
import { bankIdentity, questionSignatures } from "../../src/client/core/fingerprint.ts";
import type { Bank } from "../../src/client/core/types.ts";

// The bank contract (AGENTS.md): every edit to questions.json is a new bank revision, so these values change only
// together with a planned release step.
const course = loadCourse();
const { bankJson } = course;
const served = JSON.parse(bankJson) as Bank;

test("the served bank keeps its bytes, its content revision and its fingerprint", () => {
  // dist/client/questions.json
  assert.equal(
    createHash("sha256").update(bankJson).digest("hex"),
    "89d255646954ade91ae66c1b58492e45cfe732c1375981dbf1880564b2204cf0"
  );
  assert.equal(served.revision, "c5916b224d14428b");
  // The client fingerprints the bank after adding `figureFallbacks: {}` (D15 C8, phase C).
  const loaded: Bank = { ...served, figureFallbacks: {} };
  assert.equal(bankIdentity(loaded), "tum-entrepreneurship-study-ws2627-reviewed-ededd6e4");
});

test("question signatures stay pinned, and an aliased question keeps its earlier signature", () => {
  const signatures = questionSignatures(served.questions, served.preservedProgressSignatures);
  assert.equal(signatures["S23-1"], "S23-1-a610822d");
  assert.equal(signatures["G11-49"], "G11-49-7839eddc"); // D15 C4, phase C
});

test("course.json names every lecture and paper of the bank, and every file the bank or the tour links is served", () => {
  assert.deepEqual(courseProblems(course), []);
});
