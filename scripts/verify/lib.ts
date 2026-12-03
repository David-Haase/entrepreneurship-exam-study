import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { progressApiPath } from "../../src/shared/progress.ts";
import { coursePaths } from "../lib/course.ts";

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
}

export type Health = { ok: true; summary: string } | { ok: false; reason: string };

/** Per-port scratch state (pidfile, private build, server log), outside `dist/` so other servers are unaffected. */
export const scratchDir = (port: number) => path.join(repoRoot, "node_modules/.cache/verify-app", String(port));
export const pidfilePath = (port: number) => path.join(scratchDir(port), "server.json");
export const buildDir = (port: number) => path.join(scratchDir(port), "client");
export const baseUrl = (port: number) => `http://${host}:${String(port)}`;

export function parsePort(value: string | undefined): number {
  if (value === undefined) return defaultPort;
  const port = Number(value);
  if (Number.isInteger(port) && port > 0 && port < 65_536) return port;
  console.error(`--port needs a TCP port, got "${value}"`);
  process.exit(1);
}

export function readInstance(port: number): Instance | undefined {
  const file = pidfilePath(port);
  if (!statSync(file, { throwIfNoEntry: false })) return undefined;
  return JSON.parse(readFileSync(file, "utf8")) as Instance;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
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

function newestFile(entries: string[]): { file: string; mtime: number } {
  let newest = { file: "", mtime: 0 };
  const visit = (file: string) => {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const child of readdirSync(file)) visit(path.join(file, child));
    } else if (stat.mtimeMs > newest.mtime) {
      newest = { file, mtime: stat.mtimeMs };
    }
  };
  for (const entry of entries) visit(path.resolve(repoRoot, entry));
  return newest;
}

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
    course.variants
  ];
};
const serverInputs = ["src/server", "src/shared", "scripts/vite", "scripts/lib", "vite.config.ts"];

const bankRevision = (json: string) => (JSON.parse(json) as { revision?: unknown }).revision;

/** Is the instance on this port ours, current and usable? Read-only: GET requests, lsof, ps and file stats. */
export async function doctor(port: number): Promise<Health> {
  const fail = (reason: string): Health => ({ ok: false, reason });
  const instance = readInstance(port);
  const restart = `node scripts/verify/serve.ts stop --port ${String(port)} && node scripts/verify/serve.ts start --port ${String(port)}`;
  if (!instance)
    return fail(
      `nothing recorded for port ${String(port)}; start: node scripts/verify/serve.ts start --port ${String(port)}`
    );
  const { pid } = instance;
  if (!isAlive(pid)) return fail(`pid ${String(pid)} from the pidfile is not running; restart: ${restart}`);
  if (!isOurServer(instance)) return fail(`pid ${String(pid)} is no longer our vite preview; restart: ${restart}`);
  const owners = listeners(port);
  if (!owners.includes(pid)) {
    return fail(`port ${String(port)} is not owned by pid ${String(pid)} (listening: ${owners.join(", ") || "none"})`);
  }

  const url = baseUrl(port);
  try {
    const expected = bankRevision(readFileSync(coursePaths().questions, "utf8"));
    const page = await get(`${url}/`);
    if (page.status !== 200) return fail(`GET / answered ${String(page.status)}`);
    const bootstrap = /<script id="questions" type="application\/json">([\s\S]*?)<\/script>/.exec(page.text)?.[1];
    if (bootstrap === undefined) return fail(`GET / has no bootstrap <script id="questions">: not the app`);
    if (bankRevision(bootstrap) !== expected) return fail(`bootstrap bank revision differs from the content revision`);
    const assets = [...page.text.matchAll(/(?:src|href)="(\/static\/[^"]+)"/g)].map(match => match[1] ?? "");
    if (!assets.some(asset => asset.endsWith(".js"))) return fail(`GET / references no /static/*.js bundle`);
    for (const asset of assets) {
      const response = await get(`${url}${asset}`);
      if (response.status !== 200) return fail(`GET ${asset} answered ${String(response.status)}`);
    }
    const bank = await get(`${url}/questions.json`);
    if (bank.status !== 200) return fail(`GET /questions.json answered ${String(bank.status)}`);
    const served = bankRevision(bank.text);
    if (served !== expected) {
      return fail(`/questions.json revision ${String(served)} differs from content revision ${String(expected)}`);
    }
    const api = await get(`${url}${progressApiPath}`);
    if (api.status !== 401) return fail(`GET ${progressApiPath} without auth answered ${String(api.status)}, not 401`);

    const build = newestFile(buildInputs());
    if (build.mtime > instance.builtAt) {
      return fail(`stale build: ${path.relative(repoRoot, build.file)} changed after the build; restart: ${restart}`);
    }
    const server = newestFile(serverInputs);
    if (server.mtime > instance.startedAt) {
      return fail(`stale server: ${path.relative(repoRoot, server.file)} changed after start; restart: ${restart}`);
    }
    const built = new Date(instance.builtAt).toISOString();
    return { ok: true, summary: `ok ${url} pid ${String(pid)}, bank revision ${String(expected)}, built ${built}` };
  } catch (error) {
    return fail(`${url} is not answering: ${error instanceof Error ? error.message : String(error)}`);
  }
}
