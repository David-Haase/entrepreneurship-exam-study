import { execFileSync } from "node:child_process";

const documentation =
  /^(?:(?:docs|\.agents)\/.+\.md|AGENTS\.md|CLAUDE\.md|README\.md|aws\/README\.md|\.github\/pull_request_template\.md)$/u;
const nodeTests = /^tests\/(?:unit|server|content)\/.+\.test\.ts$/u;
// This module produces render data only. chart.test.ts covers its layout and labels.
const verifiedPureFiles = new Set(["src/client/core/chart.ts"]);
const releaseInputs =
  /^(?:aws\/(?!README\.md$)|netlify\/|src\/(?:server|shared)\/|scripts\/(?:build-lambda\.ts$|lib\/|netlify-progress\/|compare-release\.ts$)|content\/courses\/[^/]+\/questions\.json$|(?:package(?:-lock)?\.json|netlify\.toml|\.nvmrc)$)/u;

function checkLevel(paths: readonly string[]): "docs" | "node" | "browser" {
  if (paths.length === 0) return "browser";
  if (paths.every(path => documentation.test(path))) return "docs";
  return paths.every(path => documentation.test(path) || nodeTests.test(path) || verifiedPureFiles.has(path))
    ? "node"
    : "browser";
}

export function checkScope(paths: readonly string[]) {
  return {
    level: checkLevel(paths),
    reviewRelease: paths.some(path => releaseInputs.test(path))
  };
}

if (import.meta.main) {
  const [base] = process.argv.slice(2);
  if (!base) throw new Error("Pass the base commit to compare with HEAD.");
  const paths = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"], {
    encoding: "utf8"
  })
    .split("\0")
    .filter(Boolean);
  const scope = checkScope(paths);
  console.log(`level=${scope.level}`);
  console.log(`compare_release=${String(scope.reviewRelease)}`);
}
