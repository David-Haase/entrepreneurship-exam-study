import { spawn } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import { baseUrl, doctor, parsePort, playwrightCli, repoRoot } from "./lib.ts";

const usage =
  "usage: node scripts/verify/drive.ts .evidence/<run-id>/<name>.spec.{js,ts} [--port N] [playwright test args]";

// The first positional is the spec, `--port N` picks the instance, everything else goes to `playwright test`.
let spec: string | undefined;
let portArg: string | undefined;
const playwrightArgs: string[] = [];
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index] ?? "";
  if (arg === "--port") portArg = args[(index += 1)];
  else if (arg.startsWith("--port=")) portArg = arg.slice("--port=".length);
  else if (spec === undefined && !arg.startsWith("-")) spec = arg;
  else playwrightArgs.push(arg);
}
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
