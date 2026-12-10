import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const lockfile = "package-lock.json";
const root = git("rev-parse", "--show-toplevel");

function commit(ref: string): string {
  return git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);
}

function usesInstalledDependencies(base: string, candidate: string): boolean {
  const dependencies = path.join(root, "node_modules");
  if (!existsSync(dependencies)) return false;
  const locked = readFileSync(path.join(root, lockfile));
  return [base, candidate].every(ref => execFileSync("git", ["show", `${ref}:${lockfile}`]).equals(locked));
}

function releaseIdentity(cwd: string, output: string, reuseDependencies: boolean) {
  if (!reuseDependencies)
    execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd, stdio: ["ignore", "ignore", "inherit"] });
  execFileSync(process.execPath, ["scripts/build-lambda.ts", "--no-zip", output], { cwd });
  const bundled = readFileSync(path.join(output, "lambda", "aws", "progress.mjs"));
  const [bank, protocol] = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import { currentBank, currentProgressVersion } from "./src/shared/progress.ts"; console.log(currentBank.revision); console.log(currentProgressVersion);'
    ],
    { cwd, encoding: "utf8" }
  )
    .trim()
    .split("\n");
  if (!bank || !protocol) throw new Error("Cannot determine the bank revision or progress protocol.");
  return { bank, protocol, lambda: createHash("sha256").update(bundled).digest("hex") };
}

function compareRelease(base: string, candidate: string) {
  const reuseDependencies = usesInstalledDependencies(base, candidate);
  const directory = mkdtempSync(path.join(tmpdir(), "study-release-"));
  const checkout = path.join(directory, "source");
  const output = path.join(directory, "build");
  try {
    git("worktree", "add", "--detach", checkout, base);
    try {
      if (reuseDependencies) symlinkSync(path.join(root, "node_modules"), path.join(checkout, "node_modules"), "dir");
      const before = releaseIdentity(checkout, output, reuseDependencies);
      git("-C", checkout, "checkout", "--detach", candidate);
      const after = releaseIdentity(checkout, output, reuseDependencies);
      const coordinated =
        before.bank !== after.bank || before.protocol !== after.protocol || before.lambda !== after.lambda;
      return { before, after, coordinated };
    } finally {
      git("worktree", "remove", "--force", checkout);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const [baseRef, candidateRef = "HEAD"] = process.argv.slice(2);
if (!baseRef) throw new Error("Usage: node scripts/compare-release.ts <base> [candidate]");
const base = commit(baseRef);
const candidate = commit(candidateRef);
const { before, after, coordinated } = compareRelease(base, candidate);
console.log("## Progress release comparison\n");
console.log(coordinated ? "Coordinate the release before merge." : "The bank, protocol and Lambda artifact match.");
console.log("\n| Commit | Bank revision | Protocol | Lambda bundle SHA-256 |");
console.log("| --- | --- | --- | --- |");
console.log(`| ${base.slice(0, 7)} | ${before.bank} | ${before.protocol} | ${before.lambda} |`);
console.log(`| ${candidate.slice(0, 7)} | ${after.bank} | ${after.protocol} | ${after.lambda} |`);
