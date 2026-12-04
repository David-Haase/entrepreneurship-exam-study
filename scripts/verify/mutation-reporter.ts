import { writeFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
  TestStep
} from "@playwright/test/reporter";
import type { SuiteReport } from "./mutation-report.ts";

function failedAssertions(steps: readonly TestStep[], errors: ReadonlySet<string>): string[] {
  return steps.flatMap(step => {
    const stack = step.error?.stack;
    // A failed poll attempt can be followed by a passing poll. Count only errors that reached the test result.
    // Match Playwright's assertion diagnostic as well, since exceptions thrown inside a matcher also fail its step.
    if (
      step.category === "expect" &&
      stack &&
      errors.has(stack) &&
      /(?:^Error: |\n)expect\(/.test(stripVTControlCharacters(step.error?.message ?? ""))
    ) {
      const location = step.location;
      return location
        ? [`${step.title} (${path.relative(process.cwd(), location.file)}:${String(location.line)})`]
        : [step.title];
    }
    return failedAssertions(step.steps, errors);
  });
}

function assertionFailures(result: TestResult) {
  if (result.status !== "failed") return [];
  return failedAssertions(result.steps, new Set(result.errors.flatMap(error => (error.stack ? [error.stack] : []))));
}

function testSummary(test: TestCase, rootDir: string): SuiteReport["tests"][number] {
  const error = test.results.find(result => result.error)?.error;
  return {
    id: test.id,
    file: path.relative(rootDir, test.location.file),
    title: test.title,
    project: test.parent.project()?.name ?? "",
    outcome: test.outcome(),
    failedAssertions: test.results.flatMap(assertionFailures),
    ...(error ? { error: error.message ?? error.value ?? "unknown test error" } : {})
  };
}

export default class MutationReporter implements Reporter {
  private suite?: Suite;
  private rootDir = "";
  private readonly runnerErrors: string[] = [];

  onBegin(config: FullConfig, suite: Suite) {
    this.suite = suite;
    this.rootDir = config.rootDir;
  }

  onError(error: TestError) {
    this.runnerErrors.push(error.message ?? error.value ?? "unknown runner error");
  }

  onEnd(result: FullResult) {
    const file = process.env.VERIFY_MUTATION_REPORT;
    if (!file) throw new Error("Run this reporter with mutation-check.ts");
    const report: SuiteReport = {
      status: result.status,
      runnerErrors: this.runnerErrors,
      tests: this.suite?.allTests().map(test => testSummary(test, this.rootDir)) ?? []
    };
    writeFileSync(file, JSON.stringify(report));
  }

  printsToStdio() {
    return true;
  }
}
