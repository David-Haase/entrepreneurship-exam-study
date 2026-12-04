import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { isObject, parseJson } from "../../src/shared/decode.ts";
import { progressApiPath } from "../../src/shared/progress.ts";
import { coursePaths } from "../lib/course.ts";
import { readJson } from "../lib/json.ts";

/** Shared by the verify-app helpers: where an instance's bookkeeping lives and the read-only health check. */
export const repoRoot = path.resolve(import.meta.dirname, "../..");
export const viteBin = path.join(repoRoot, "node_modules/vite/bin/vite.js");
export const playwrightCli = path.join(repoRoot, "node_modules/@playwright/test/cli.js");
export const defaultPort = 4180;
export const host = "127.0.0.1";

export interface Instance {
  pid: number;
  port: number;
  outDir: string;
  log: string;
  builtAt: number;
  startedAt: number;
  serverFingerprint?: string;
}

export type Health = { ok: true; summary: string } | { ok: false; reason: string };

/** Per-port scratch state (pidfile, private build, server log), outside `dist/` so other servers are unaffected. */
export const scratchDir = (port: number) => path.join(repoRoot, "node_modules/.cache/verify-app", String(port));
export const pidfilePath = (port: number) => path.join(scratchDir(port), "server.json");
export const buildDir = (port: number) => path.join(scratchDir(port), "client");
export const buildFingerprintPath = (port: number) => path.join(scratchDir(port), "build-inputs.sha256");
export const baseUrl = (port: number) => `http://${host}:${String(port)}`;

export function parsePort(value: string | undefined): number {
  if (value === undefined) return defaultPort;
  const port = Number(value);
  if (Number.isInteger(port) && port > 0 && port < 65_536) return port;
  console.error(`--port needs a TCP port, got "${value}"`);
  process.exit(1);
}

function isInstance(value: unknown): value is Instance {
  return (
    isObject(value) &&
    ["pid", "port", "builtAt", "startedAt"].every(name => Number.isFinite(value[name])) &&
    typeof value.outDir === "string" &&
    typeof value.log === "string" &&
    (value.serverFingerprint === undefined || typeof value.serverFingerprint === "string")
  );
}

/** The instance recorded for the port; a pidfile serve.ts did not write is an error, since its server is unknown. */
export function readInstance(port: number): Instance | undefined {
  const file = pidfilePath(port);
  if (!statSync(file, { throwIfNoEntry: false })) return undefined;
  const instance = readJson(file);
  if (!isInstance(instance)) {
    throw new Error(
      `${file} is not a pidfile from serve.ts; stop whatever serves port ${String(port)}, then delete it`
    );
  }
  return instance;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isObject(error) && error["code"] === "EPERM";
  }
}

/** Pids with a listening TCP socket on the port. */
export function listeners(port: number): number[] {
  const result = spawnSync("lsof", ["-nP", `-iTCP:${String(port)}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
  if (result.error) throw new Error("lsof is needed to check who owns the port", { cause: result.error });
  return [...new Set(result.stdout.split("\n").filter(Boolean).map(Number))];
}

/** True while the pid is still the `vite preview` that serve.ts started for this port, not a recycled pid. */
export function isOurServer(instance: Instance): boolean {
  const command = spawnSync("ps", ["-o", "command=", "-p", String(instance.pid)], { encoding: "utf8" }).stdout;
  return command.includes(`${viteBin} preview`) && command.includes(`--port ${String(instance.port)}`);
}

async function get(url: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(5_000) });
  return { status: response.status, text: await response.text() };
}

function inputEntries(root: string, file: string): string[] {
  const name = path.relative(root, file);
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) return [JSON.stringify([name, "missing"])];
  if (!stat.isDirectory()) return [JSON.stringify([name, "file", stat.size, stat.mtimeMs])];
  return [
    JSON.stringify([name, "directory"]),
    ...readdirSync(file).flatMap(child => inputEntries(root, path.join(file, child)))
  ];
}

export const inputFingerprint = (root: string, entries: readonly string[]) =>
  createHash("sha256")
    .update(
      entries
        .flatMap(entry => inputEntries(root, path.resolve(root, entry)))
        .sort()
        .join("\n")
    )
    .digest("hex");

// Inputs of `vite build`, and of the preview server process (it loads vite.config.ts and the local progress API).
const buildInputs = () => {
  const course = coursePaths();
  return [
    "src/client",
    "src/shared",
    "scripts/vite",
    "scripts/lib",
    "vite.config.ts",
    course.questions,
    course.variants,
    course.course,
    course.publicDir
  ];
};
const serverInputs = ["src/server", "src/shared", "scripts/vite", "scripts/lib", "vite.config.ts"];
export const buildFingerprint = () => inputFingerprint(repoRoot, buildInputs());
export const serverFingerprint = () => inputFingerprint(repoRoot, serverInputs);

export function readBuildFingerprint(port: number): string | undefined {
  const file = buildFingerprintPath(port);
  return statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, "utf8").trim() : undefined;
}

/** The `revision` of a bank's JSON text; text that is no JSON object has none. */
function bankRevision(json: string): unknown {
  const parsed = parseJson(json);
  return parsed.ok && isObject(parsed.value) ? parsed.value["revision"] : undefined;
}

function contentRevision(): string {
  const file = coursePaths().questions;
  const bank = readJson(file);
  if (!isObject(bank) || typeof bank.revision !== "string") throw new Error(`${file} has no revision`);
  return bank.revision;
}

const restartCommand = (port: number) =>
  `node scripts/verify/serve.ts stop --port ${String(port)} && node scripts/verify/serve.ts start --port ${String(port)}`;

/** Why the recorded pid is not our live server on its port, or undefined when it is. */
function checkProcess(instance: Instance): string | undefined {
  const { pid, port } = instance;
  if (!isAlive(pid)) return `pid ${String(pid)} from the pidfile is not running; restart: ${restartCommand(port)}`;
  if (!isOurServer(instance))
    return `pid ${String(pid)} is no longer our vite preview; restart: ${restartCommand(port)}`;
  const owners = listeners(port);
  if (owners.includes(pid)) return undefined;
  return `port ${String(port)} is not owned by pid ${String(pid)} (listening: ${owners.join(", ") || "none"})`;
}

/** Why `/` is not the app of the content revision with its bundles, or undefined when it is. */
async function checkPage(url: string, expected: string): Promise<string | undefined> {
  const page = await get(`${url}/`);
  if (page.status !== 200) return `GET / answered ${String(page.status)}`;
  const bootstrap = /<script id="questions" type="application\/json">([\s\S]*?)<\/script>/.exec(page.text)?.[1];
  if (bootstrap === undefined) return `GET / has no bootstrap <script id="questions">: not the app`;
  if (bankRevision(bootstrap) !== expected) return `bootstrap bank revision differs from the content revision`;
  const assets = [...page.text.matchAll(/(?:src|href)="(\/static\/[^"]+)"/g)].map(match => match[1] ?? "");
  if (!assets.some(asset => asset.endsWith(".js"))) return `GET / references no /static/*.js bundle`;
  for (const asset of assets) {
    const response = await get(`${url}${asset}`);
    if (response.status !== 200) return `GET ${asset} answered ${String(response.status)}`;
  }
  return undefined;
}

/** Why `/questions.json` or the progress API is not the current one, or undefined when both are. */
async function checkEndpoints(url: string, expected: string): Promise<string | undefined> {
  const bank = await get(`${url}/questions.json`);
  if (bank.status !== 200) return `GET /questions.json answered ${String(bank.status)}`;
  const served = bankRevision(bank.text);
  if (served !== expected)
    return `/questions.json revision ${String(served)} differs from content revision ${expected}`;
  const api = await get(`${url}${progressApiPath}`);
  if (api.status !== 401) return `GET ${progressApiPath} without auth answered ${String(api.status)}, not 401`;
  return undefined;
}

/** Why the build or server no longer has the same inputs it started with. */
function checkFreshness(instance: Instance): string | undefined {
  const restart = restartCommand(instance.port);
  if (readBuildFingerprint(instance.port) !== buildFingerprint())
    return `stale build: build inputs changed or were never recorded; restart: ${restart}`;
  if (instance.serverFingerprint !== serverFingerprint())
    return `stale server: server inputs changed or were never recorded; restart: ${restart}`;
  return undefined;
}

/** Is the instance on this port ours, current and usable? Read-only: GET requests, lsof, ps and file stats. */
export async function doctor(port: number): Promise<Health> {
  const instance = readInstance(port);
  if (!instance) {
    const start = `node scripts/verify/serve.ts start --port ${String(port)}`;
    return { ok: false, reason: `nothing recorded for port ${String(port)}; start: ${start}` };
  }
  const url = baseUrl(port);
  try {
    const invalid = checkProcess(instance) ?? checkFreshness(instance);
    if (invalid) return { ok: false, reason: invalid };
    const expected = contentRevision();
    const reason = (await checkPage(url, expected)) ?? (await checkEndpoints(url, expected));
    if (reason) return { ok: false, reason };
    const built = new Date(instance.builtAt).toISOString();
    return { ok: true, summary: `ok ${url} pid ${String(instance.pid)}, bank revision ${expected}, built ${built}` };
  } catch (error) {
    return { ok: false, reason: `${url}: ${error instanceof Error ? error.message : String(error)}` };
  }
}
