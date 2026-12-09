import { execFileSync } from "node:child_process";

const documentation =
  /^(?:(?:docs|\.agents)\/.+\.md|AGENTS\.md|CLAUDE\.md|README\.md|aws\/README\.md|\.github\/pull_request_template\.md)$/u;
const releaseInputs =
  /^(?:aws\/(?!README\.md$)|netlify\/|src\/(?:server|shared)\/|scripts\/(?:build-lambda\.ts$|lib\/course\.ts$|netlify-progress\/)|content\/courses\/[^/]+\/questions\.json$|(?:package(?:-lock)?\.json|netlify\.toml|\.nvmrc)$)/u;

export function checkScope(paths: readonly string[]) {
  return {
    docsOnly: paths.length > 0 && paths.every(path => documentation.test(path)),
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
  console.log(`docs-only=${String(scope.docsOnly)}`);
  if (scope.reviewRelease) {
    console.error("Release inputs changed. Check the bank, protocol and Lambda artifact before merging.");
  }
}
