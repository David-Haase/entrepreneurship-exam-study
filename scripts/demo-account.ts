import { spawnSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import {
  currentBank,
  currentProgressVersion,
  decodeProgressDocument,
  progressApiPath,
  type ProgressDocument
} from "../src/shared/progress.ts";
import { readJson } from "./lib/json.ts";
import { baseUrl, parsePort, playwrightCli, repoRoot } from "./verify/lib.ts";

const usage = "usage: node scripts/demo-account.ts [--seed N] [--days 7-30] [--port N] [--site URL] [--dry-run]";
const { values } = parseArgs({
  options: {
    seed: { type: "string" },
    days: { type: "string", default: "12" },
    port: { type: "string", default: "4189" },
    site: { type: "string", default: "https://entrepreneurship-exam-study.netlify.app" },
    "dry-run": { type: "boolean", default: false }
  }
});

function fail(message: string): never {
  console.error(`demo-account: ${message}\n${usage}`);
  process.exit(1);
}

function siteUrl(value: string): URL {
  const url = URL.parse(value);
  const loopback =
    url?.hostname === "localhost" || (url !== null && isIPv4(url.hostname) && url.hostname.startsWith("127."));
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) {
    fail(`--site must be an HTTPS URL or a loopback HTTP URL, got "${value}"`);
  }
  return url;
}

function node(args: readonly string[], env: Record<string, string> = {}): boolean {
  const result = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: { ...process.env, ...env }
  });
  return result.status === 0;
}

/** Only create new profiles, even when the preview document has already synced many times. */
async function upload(site: URL, document: ProgressDocument): Promise<string> {
  const url = new URL(progressApiPath, site);
  url.searchParams.set("bank", currentBank.id);
  url.searchParams.set("bankRevision", currentBank.revision);
  url.searchParams.set("progressVersion", currentProgressVersion);
  const key = randomBytes(32).toString("hex");
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const body = JSON.stringify({ ...document, revision: 0 });
  const saved = await fetch(url, { method: "PUT", headers, body });
  if (!saved.ok) fail(`upload failed with HTTP ${String(saved.status)}: ${await saved.text()}`);
  const response = await fetch(url, { headers });
  if (!response.ok) fail(`reading the new profile back failed with HTTP ${String(response.status)}`);
  if (!isDeepStrictEqual(await response.json(), { ...document, revision: 1 })) {
    fail("the new profile did not read back as uploaded");
  }
  const link = new URL("/", site);
  link.hash = new URLSearchParams({ pair: key }).toString();
  return link.href;
}

function simulate(outDir: string, seed: number, days: number, port: number): ProgressDocument {
  const portArg = ["--port", String(port)];
  if (!node(["scripts/verify/serve.ts", "start", ...portArg])) fail("the private preview did not start");
  const env = {
    E2E_BASE_URL: baseUrl(port),
    DEMO_OUT: outDir,
    DEMO_SEED: String(seed),
    DEMO_DAYS: String(days),
    TZ: "Europe/Berlin"
  };
  const passed = node([playwrightCli, "test", "--config", "tests/demo/playwright.config.ts"], env);
  node(["scripts/verify/serve.ts", "stop", ...portArg]);
  if (!passed) fail(`the demo learner failed; see ${outDir}`);
  const document = decodeProgressDocument(readJson(path.join(outDir, "progress.json")));
  if (!document.ok) fail(`the simulated progress is not a valid document: ${document.error.message}`);
  return document.value;
}

const seed = values.seed === undefined ? randomInt(1, 2 ** 31 - 1) : Number(values.seed);
const days = Number(values.days);
if (!Number.isSafeInteger(seed) || seed < 1) fail(`--seed must be a positive integer, got "${String(values.seed)}"`);
if (!Number.isInteger(days) || days < 7 || days > 30) fail(`--days must be 7 to 30, got "${values.days}"`);
const site = siteUrl(values.site);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.join(repoRoot, ".evidence", "demo-account", `${stamp}-seed-${String(seed)}`);
mkdirSync(outDir, { recursive: true });

const document = simulate(outDir, seed, days, parsePort(values.port));
const summary = `${String(Object.keys(document.records).length)} cards, ${String(document.exams?.length ?? 0)} exams`;
if (values["dry-run"]) {
  console.log(`demo-account: dry run with seed ${String(seed)} (${summary}); nothing uploaded. Output: ${outDir}`);
} else {
  const link = await upload(site, document);
  writeFileSync(path.join(outDir, "link.txt"), `${link}\n`, { mode: 0o600 });
  console.log(`demo-account: seed ${String(seed)} (${summary}). Output: ${outDir}\n\n${link}\n`);
}
