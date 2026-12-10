import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { loadCourse } from "./lib/course.ts";

// `--no-zip` only builds the bundle, for checks that load it without deploying it.
const { values: flags, positionals } = parseArgs({
  options: { "no-zip": { type: "boolean", default: false } },
  allowPositionals: true
});
const root = fileURLToPath(new URL("../", import.meta.url));
const outRoot = path.resolve(positionals[0] ?? path.join(root, "dist"));
const lambdaDirectory = path.join(outRoot, "lambda");
const archive = path.join(outRoot, "lambda.zip");
// Lambda resolves the handler string "aws/progress.handler" against the archive root.
const entry = path.join(lambdaDirectory, "aws/progress.mjs");

loadCourse();
rmSync(lambdaDirectory, { recursive: true, force: true });
rmSync(archive, { force: true });
await build({
  entryPoints: [path.join(root, "aws/progress.ts")],
  outfile: entry,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Prefer the SDK's ES module builds; CommonJS left in an ES module bundle cannot require() Node built-ins.
  mainFields: ["module", "main"],
  // Module paths are embedded in the bundle; a symlinked node_modules must not change the release fingerprint.
  preserveSymlinks: true,
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  logLevel: "warning"
});

if (flags["no-zip"]) {
  console.log(`Built ${entry}.`);
} else {
  const zip = spawnSync("zip", ["-qr", archive, "aws"], { cwd: lambdaDirectory, stdio: "inherit" });
  if (zip.error) throw new Error(`Built ${entry}, but zip is unavailable to create ${archive}`, { cause: zip.error });
  if (zip.status !== 0) throw new Error(`zip exited with status ${String(zip.status)}`);
  console.log(`Built ${entry} and ${archive}.`);
}
