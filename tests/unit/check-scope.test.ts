import assert from "node:assert/strict";
import { test } from "node:test";
import { checkScope } from "../../scripts/check-scope.ts";

test("the PR runs the highest check level required by its changed files", () => {
  assert.deepEqual(checkScope(["AGENTS.md", "docs/deployment.md", ".agents/skills/correct/SKILL.md"]), {
    level: "docs",
    reviewRelease: false
  });
  assert.equal(checkScope(["tests/unit/chart.test.ts", "AGENTS.md"]).level, "node");
  assert.equal(checkScope(["tests/content/bank.test.ts"]).level, "node");
  for (const browser of [
    "src/client/core/chart.ts",
    "src/client/ui/progress/screen.ts",
    "src/client/state/progress-store.ts",
    "tests/e2e/fixtures.ts"
  ]) {
    assert.equal(checkScope(["tests/unit/chart.test.ts", browser]).level, "browser");
  }
  assert.equal(checkScope([]).level, "browser");
  assert.equal(checkScope([".agents/tools/run.sh"]).level, "browser");
  assert.equal(checkScope(["docs/data.md\nsrc/client/change.ts"]).level, "browser");
});

test("changes that can affect release compatibility ask the operator to compare artifacts", () => {
  assert.equal(checkScope(["src/client/core/chart.ts", "src/client/ui/exam/screen.ts"]).reviewRelease, false);
  for (const path of [
    "content/courses/tum-entrepreneurship/questions.json",
    "src/shared/progress.ts",
    "src/server/progress/api.ts",
    "aws/progress.ts",
    "netlify.toml",
    "package-lock.json",
    "tsconfig.json",
    "tsconfig.base.json",
    "src/tsconfig.json"
  ]) {
    assert.deepEqual(checkScope([path]), { level: "browser", reviewRelease: true }, path);
  }
});
