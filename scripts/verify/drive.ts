import { spawn } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { baseUrl, doctor, parsePort, playwrightCli, repoRoot } from "./lib.ts";

const usage =
  "usage: node scripts/verify/drive.ts .evidence/<run-id>/<name>.spec.{js,ts} [--port N] [playwright test args]";

// The first positional is the spec, `--port N` picks the instance, every other argument goes to `playwright test`
// as written.
const args = process.argv.slice(2);
const { tokens } = parseArgs({
  args,
  options: { port: { type: "string" } },
  strict: false,
  allowPositionals: true,
  tokens: true
});
let spec: string | undefined;
let portArg: string | undefined;
const passed = new Set<number>();
for (const token of tokens) {
  if (token.kind === "option" && token.name === "port") portArg = token.value;
  else if (token.kind === "positional" && spec === undefined) spec = token.value;
  else passed.add(token.index);
}
const playwrightArgs = [...passed].map(index => args[index] ?? "");
if (!spec || !/\.spec\.(?:m?js|ts)$/.test(spec) || !existsSync(spec)) {
  console.error(`drive: ${usage}`);
  process.exit(1);
}
const port = parsePort(portArg);
const specPath = path.resolve(spec);

// Refuse to drive an instance that is not ours, not current or not usable; the result is logged with the evidence.
const health = await doctor(port);
appendFileSync(
  path.join(path.dirname(specPath), "doctor.txt"),
  `${new Date().toISOString()} before ${path.basename(specPath)}: ${health.ok ? health.summary : `FAIL ${health.reason}`}\n`
);
if (!health.ok) {
  console.error(`drive: doctor: ${health.reason}`);
  process.exit(1);
}

const config = path.join(import.meta.dirname, "playwright.drive.config.ts");
const child = spawn(process.execPath, [playwrightCli, "test", "--config", config, ...playwrightArgs], {
  cwd: repoRoot,
  stdio: "inherit",
  env: { ...process.env, E2E_BASE_URL: baseUrl(port), VERIFY_DRIVE_SPEC: specPath }
});
child.on("exit", code => {
  process.exitCode = code ?? 1;
});
