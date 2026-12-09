import assert from "node:assert/strict";
import { test } from "node:test";
import { checkScope } from "../../scripts/check-scope.ts";

test("the fast check only applies when every changed path is known documentation", () => {
  assert.deepEqual(checkScope(["AGENTS.md", "docs/deployment.md", ".agents/skills/correct/SKILL.md"]), {
    docsOnly: true,
    reviewRelease: false
  });
  assert.equal(checkScope([]).docsOnly, false);
  assert.equal(checkScope(["docs/fix.md", "src/client/core/chart.ts"]).docsOnly, false);
  assert.equal(checkScope([".agents/tools/run.sh"]).docsOnly, false);
  assert.equal(checkScope(["docs/data.md\nsrc/client/change.ts"]).docsOnly, false);
});

test("changes that can affect release compatibility ask the operator to compare artifacts", () => {
  assert.equal(checkScope(["src/client/core/chart.ts", "src/client/ui/exam/screen.ts"]).reviewRelease, false);
  for (const path of [
    "content/courses/tum-entrepreneurship/questions.json",
    "src/shared/progress.ts",
    "src/server/progress/api.ts",
    "aws/progress.ts",
    "netlify.toml",
    "package-lock.json"
  ]) {
    assert.deepEqual(checkScope([path]), { docsOnly: false, reviewRelease: true }, path);
  }
});
