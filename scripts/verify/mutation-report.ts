import {
  array,
  decodeJson,
  formatDecodeError,
  isOneOf,
  object,
  optional,
  refine,
  text
} from "../../src/shared/decode.ts";

const decodeReport = object({
  status: text,
  runnerErrors: array(text),
  tests: array(
    object({
      id: text,
      file: text,
      title: text,
      project: text,
      outcome: refine(
        text,
        value => isOneOf(["skipped", "expected", "unexpected", "flaky"], value),
        "invalid test outcome"
      ),
      failedAssertions: array(text),
      error: optional(text)
    })
  )
});

export type SuiteReport = ReturnType<typeof readSuiteReport>;

export interface MutationTest {
  file: string;
  title: string;
  assertion?: string;
}

export function readSuiteReport(contents: string, exitCode: number | null) {
  const parsed = decodeJson(contents, decodeReport);
  if (!parsed.ok) throw new Error(`Invalid Playwright report: ${formatDecodeError(parsed.error)}`);
  const report = parsed.value;
  if (report.runnerErrors.length) throw new Error(`Playwright runner errors: ${report.runnerErrors.join("\n")}`);
  if (report.status !== "passed" && report.status !== "failed")
    throw new Error(`Playwright did not finish: ${report.status}`);
  if (exitCode !== (report.status === "passed" ? 0 : 1))
    throw new Error(`Playwright exit code ${String(exitCode)} disagrees with reported status ${report.status}`);
  if (report.tests.some(test => test.outcome === "flaky")) throw new Error("Playwright reported flaky tests");
  if (new Set(report.tests.map(test => test.id)).size !== report.tests.length)
    throw new Error("Playwright reported duplicate test IDs");
  if (report.tests.some(test => test.outcome === "unexpected") !== (report.status === "failed"))
    throw new Error(`Playwright test outcomes disagree with reported status ${report.status}`);
  return report;
}

const inventory = ({ tests }: SuiteReport) =>
  JSON.stringify(tests.map(test => [test.id, test.outcome === "skipped"]).sort());

const matchesTest = (actual: MutationTest, expected: MutationTest) =>
  actual.file === expected.file && actual.title === expected.title;

export function mutationFailure(control: SuiteReport, report: SuiteReport, expected: MutationTest) {
  if (inventory(control) !== inventory(report)) throw new Error("Playwright test inventory differs from the control");
  if (!control.tests.some(test => test.outcome === "expected" && matchesTest(test, expected)))
    throw new Error(`Designated test did not pass in the control: ${expected.file} > ${expected.title}`);
  for (const test of report.tests.filter(test => matchesTest(test, expected) && test.outcome === "unexpected")) {
    const assertion = test.failedAssertions.find(
      failure => !expected.assertion || failure === expected.assertion || failure.startsWith(`${expected.assertion} (`)
    );
    if (assertion) return `[${test.project}] ${test.title} > ${assertion}`;
  }
  return undefined;
}
