import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  baseUrl,
  buildDir,
  buildFingerprint,
  buildFingerprintPath,
  doctor,
  host,
  isAlive,
  isOurServer,
  listeners,
  parsePort,
  pidfilePath,
  readBuildFingerprint,
  readInstance,
  repoRoot,
  scratchDir,
  serverFingerprint,
  viteBin,
  type Instance
} from "./lib.ts";

const usage = "usage: node scripts/verify/serve.ts start|stop|status [--port N] [--no-build]";
const readyTimeout = 30_000;
const { values, positionals } = parseArgs({
  options: { port: { type: "string" }, "no-build": { type: "boolean", default: false } },
  allowPositionals: true
});
const port = parsePort(values.port);

function fail(message: string): never {
  console.error(`serve: ${message}`);
  process.exit(1);
}

const tail = (file: string) => readFileSync(file, "utf8").trimEnd().split("\n").slice(-15).join("\n");

/** Signal the process group serve.ts created (the preview and anything it spawned), then the pid alone. */
function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(-pid, name);
  } catch {
    process.kill(pid, name);
  }
}

async function terminate(pid: number) {
  for (const name of ["SIGTERM", "SIGKILL"] as const) {
    signal(pid, name);
    for (let wait = 0; wait < 40 && isAlive(pid); wait += 1) await sleep(125);
    if (!isAlive(pid)) return;
  }
  fail(`pid ${String(pid)} survived SIGKILL`);
}

/** Refuses to start over our running server or a port someone else holds, and clears a stale pidfile. */
function ensurePortFree() {
  const previous = readInstance(port);
  if (previous && isAlive(previous.pid) && isOurServer(previous)) {
    fail(`already running at ${baseUrl(port)} (pid ${String(previous.pid)}); stop it first or pick another --port`);
  }
  rmSync(pidfilePath(port), { force: true });
  const holders = listeners(port);
  if (holders.length)
    fail(`port ${String(port)} is in use by pid ${holders.join(", ")}, not ours; pick another --port`);
}

/** Builds the checkout into the port's private build, or with --no-build checks that an earlier one exists. */
function buildClient(outDir: string) {
  mkdirSync(scratchDir(port), { recursive: true });
  const fingerprint = buildFingerprint();
  const recorded = buildFingerprintPath(port);
  if (values["no-build"]) {
    if (!existsSync(path.join(outDir, "index.html")))
      fail(`no earlier build for port ${String(port)}; drop --no-build`);
    if (readBuildFingerprint(port) !== fingerprint)
      fail(`build inputs changed or were never recorded for port ${String(port)}; drop --no-build`);
    return;
  }
  rmSync(recorded, { force: true });
  const build = spawnSync(
    process.execPath,
    [viteBin, "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"],
    { cwd: repoRoot, stdio: "inherit" }
  );
  if (build.status !== 0) fail(`vite build failed with status ${String(build.status)}`);
  if (fingerprint !== buildFingerprint()) fail("build inputs changed during the build; start again");
  writeFileSync(recorded, `${fingerprint}\n`);
}

/** Starts `vite preview` detached in its own process group, logging to the scratch dir, and records it. */
function spawnPreview(outDir: string): { child: ChildProcess; instance: Instance } {
  const log = path.join(scratchDir(port), "server.log");
  const fingerprint = serverFingerprint();
  const output = openSync(log, "w");
  const startedAt = Date.now();
  // The TCP port and build directory belong to this instance. Vite's checkout-wide preview lock ignores both.
  const child = spawn(
    process.execPath,
    [viteBin, "preview", "--host", host, "--port", String(port), "--strictPort", "--outDir", outDir, "--bypass-lock"],
    { cwd: repoRoot, detached: true, stdio: ["ignore", output, output] }
  );
  closeSync(output);
  const { pid } = child;
  if (pid === undefined) fail(`vite preview did not start; see ${log}`);
  child.unref();
  const builtAt = statSync(path.join(outDir, "index.html")).mtimeMs;
  const instance: Instance = { pid, port, outDir, log, builtAt, startedAt, serverFingerprint: fingerprint };
  writeFileSync(pidfilePath(port), `${JSON.stringify(instance, null, 2)}\n`);
  return { child, instance };
}

/** Polls the doctor until it passes; a preview that exits or is not ready in time is cleaned up and fails. */
async function waitUntilReady(child: ChildProcess, { pid, log, startedAt }: Instance): Promise<string> {
  let health = await doctor(port);
  while (!health.ok) {
    if (child.exitCode !== null || child.signalCode !== null || !isAlive(pid)) {
      rmSync(pidfilePath(port), { force: true });
      fail(`vite preview exited before it was ready (${health.reason}); ${log}:\n${tail(log)}`);
    }
    if (Date.now() - startedAt > readyTimeout) {
      await terminate(pid);
      rmSync(pidfilePath(port), { force: true });
      fail(`not ready after ${String(readyTimeout / 1000)} s: ${health.reason}; see ${log}`);
    }
    await sleep(250);
    health = await doctor(port);
  }
  return health.summary;
}

async function start() {
  ensurePortFree();
  const outDir = buildDir(port);
  buildClient(outDir);
  const { child, instance } = spawnPreview(outDir);
  const summary = await waitUntilReady(child, instance);
  console.log(`ready: ${summary}`);
  console.log(`log: ${instance.log}`);
  console.log(`stop: node scripts/verify/serve.ts stop --port ${String(port)}`);
}

async function stop() {
  const instance = readInstance(port);
  if (!instance) {
    console.log(`nothing to stop: no instance recorded for port ${String(port)}`);
    return;
  }
  const { pid } = instance;
  if (isAlive(pid) && isOurServer(instance)) {
    await terminate(pid);
    console.log(`stopped pid ${String(pid)} on port ${String(port)}`);
  } else if (isAlive(pid)) {
    console.log(`pid ${String(pid)} is no longer our vite preview (recycled pid); left it running`);
  } else {
    console.log(`pid ${String(pid)} had already exited`);
  }
  rmSync(buildDir(port), { recursive: true, force: true });
  rmSync(buildFingerprintPath(port), { force: true });
  rmSync(pidfilePath(port), { force: true });
  const holders = listeners(port);
  console.log(
    holders.length
      ? `port ${String(port)} is still held by pid ${holders.join(", ")}, not ours`
      : `port ${String(port)} is free`
  );
  console.log(`build removed; server log kept at ${instance.log}`);
}

async function status() {
  const instance = readInstance(port);
  if (!instance) {
    console.log(`not running: no instance recorded for port ${String(port)}`);
    process.exitCode = 1;
    return;
  }
  console.log(`pid ${String(instance.pid)} at ${baseUrl(port)}, log ${instance.log}`);
  const health = await doctor(port);
  console.log(health.ok ? health.summary : `doctor: ${health.reason}`);
  if (!health.ok) process.exitCode = 1;
}

if (positionals[0] === "start") await start();
else if (positionals[0] === "stop") await stop();
else if (positionals[0] === "status") await status();
else fail(usage);
