import assert from "node:assert/strict";
import { test } from "node:test";
import { mutationFailure, readSuiteReport, type SuiteReport } from "../../scripts/verify/mutation-report.ts";

type TestSummary = SuiteReport["tests"][number];
const designated: TestSummary = {
  id: "desktop-designated",
  file: "study.spec.ts",
  project: "desktop",
  title: "the designated journey",
  outcome: "expected",
  failedAssertions: []
};
const unrelated: TestSummary = {
  ...designated,
  id: "desktop-unrelated",
  title: "another journey"
};
const failed = (test: TestSummary, failedAssertions: string[] = []): TestSummary => ({
  ...test,
  outcome: "unexpected",
  failedAssertions,
  error: "test failed"
});
const report = (status: SuiteReport["status"], tests: TestSummary[], runnerErrors: string[] = []) =>
  JSON.stringify({ status, tests, runnerErrors });
const control = readSuiteReport(report("passed", [designated, unrelated]), 0);

test("only an assertion failure in the designated browser journey counts", () => {
  const properFailure = failed(designated, ["Expect a visible answer"]);
  const caught = readSuiteReport(report("failed", [unrelated, properFailure]), 1);
  assert.equal(
    mutationFailure(control, caught, designated),
    "[desktop] the designated journey > Expect a visible answer"
  );

  const wrongFailure = readSuiteReport(report("failed", [designated, failed(unrelated, ["Expect something else"])]), 1);
  assert.equal(mutationFailure(control, wrongFailure, designated), undefined);

  const exception = readSuiteReport(report("failed", [failed(designated), unrelated]), 1);
  assert.equal(mutationFailure(control, exception, designated), undefined);
});

test("runner errors, flaky tests and inconsistent exit codes invalidate a report", () => {
  const failedTests = [failed(designated, ["Expect a visible answer"]), unrelated];
  assert.throws(() => readSuiteReport(report("failed", failedTests, ["worker crashed"]), 1), /runner errors/);
  assert.throws(() => readSuiteReport(report("failed", failedTests), 0), /exit code/);
  const flaky: TestSummary = { ...designated, outcome: "flaky", failedAssertions: ["Expect a visible answer"] };
  assert.throws(() => readSuiteReport(report("passed", [flaky, unrelated]), 0), /flaky tests/);
});

test("a named assertion rules out other failures inside the designated journey", () => {
  const expected = { ...designated, assertion: "Expect a visible answer" };
  const wrong = readSuiteReport(report("failed", [failed(designated, ["Expect a visible button"]), unrelated]), 1);
  assert.equal(mutationFailure(control, wrong, expected), undefined);
  const actual = failed(designated, ["Expect a visible answer (study.spec.ts:1)"]);
  const caught = readSuiteReport(report("failed", [actual, unrelated]), 1);
  assert.equal(
    mutationFailure(control, caught, expected),
    "[desktop] the designated journey > Expect a visible answer (study.spec.ts:1)"
  );
});

test("an equally large suite with a replacement or newly skipped journey cannot prove a mutation", () => {
  const failedTest = failed(designated, ["Expect a visible answer"]);
  const replacement = readSuiteReport(report("failed", [failedTest, { ...unrelated, id: "desktop-other" }]), 1);
  assert.throws(() => mutationFailure(control, replacement, designated), /test inventory/);

  const skipped = readSuiteReport(report("failed", [failedTest, { ...unrelated, outcome: "skipped" }]), 1);
  assert.throws(() => mutationFailure(control, skipped, designated), /test inventory/);
});
