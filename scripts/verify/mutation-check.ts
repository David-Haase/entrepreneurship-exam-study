import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { build, preview, type Plugin } from "vite";
import { array, decodeJson, integer, object, optional, text } from "../../src/shared/decode.ts";
import { host, playwrightCli, repoRoot } from "./lib.ts";

// Usage: node scripts/verify/mutation-check.ts
// Each mutation is one deliberate source break. The e2e suite must fail on every one; `search` must match its file
// exactly once, so a refactor that moves the code turns into an error instead of a silent pass.
const mutations = [
  {
    name: "first review interval 2 -> 3 days",
    file: "src/shared/progress.ts",
    search: "[2, 4, 7, 14, 21]",
    replace: "[3, 4, 7, 14, 21]"
  },
  {
    name: "sync progressVersion 7 -> 6",
    file: "src/client/state/sync.ts",
    search: 'url.searchParams.set("progressVersion", currentProgressVersion);',
    replace: 'url.searchParams.set("progressVersion", "6");'
  },
  {
    name: "shuffleOptionOrder skips the last swap",
    file: "src/client/core/card.ts",
    search: "copy.length - 1; index > 0;",
    replace: "copy.length - 1; index > 1;"
  },
  {
    name: "review-again announcement text",
    file: "src/client/core/study-actions.ts",
    search: '"Review again later in this session."',
    replace: '"Review later in this session."'
  },
  {
    name: ".choice-row padding",
    file: "src/client/styles/question.css",
    search: "padding: 0.62rem 0.8rem;",
    replace: "padding: 0.7rem 0.8rem;"
  },
  {
    name: "sync gives up after a 409 instead of retrying",
    file: "src/client/state/sync.ts",
    search: 'if (status === 409) return "retry";',
    replace: 'if (status === 409) return failed("busy");'
  },
  {
    name: "sync no longer recognises a 410",
    file: "src/client/state/sync.ts",
    search: 'if (status === 410) return { kind: "reload-required", request: "PUT" };',
    replace: 'if (status === 411) return { kind: "reload-required", request: "PUT" };'
  },
  {
    name: "progress saves skip the cross-tab Web Lock",
    file: "src/client/state/storage.ts",
    search: "if (!locks) return Promise.resolve(runTask(task));",
    replace: "if (true) return Promise.resolve(runTask(task));"
  },
  {
    name: "no pending-progress copy while a save waits",
    file: "src/client/state/progress-store.ts",
    search: "writeTabState(deps.storage.session, target.keys, view, needsSave ? text : null);",
    replace: "writeTabState(deps.storage.session, target.keys, view, null);"
  },
  {
    name: "a reload ignores pending-progress",
    file: "src/client/state/local-progress.ts",
    search: 'pending.kind === "progress"',
    replace: 'false && pending.kind === "progress"'
  },
  {
    name: "other tabs' progress writes are ignored",
    file: "src/client/state/storage-keys.ts",
    search: 'if (profile && (key === profile.progress || key === profile.samples)) return { kind: "progress" };',
    replace: 'if (profile && key === profile.samples) return { kind: "progress" };'
  },
  {
    name: "other tabs' bank imports are ignored",
    file: "src/client/state/storage-keys.ts",
    search: 'if (key === keys.customBank) return { kind: "custom-bank" };',
    replace: 'if (key === "") return { kind: "custom-bank" };'
  },
  {
    name: "any non-empty pair link is accepted",
    file: "src/client/state/device-key.ts",
    search: "const validLink = supplied !== null && keyPattern.test(supplied);",
    replace: "const validLink = supplied !== null && supplied.length > 0;"
  },
  {
    name: "sync uploads despite an external bank revision",
    file: "src/client/state/sync.ts",
    search: "if (!isCurrent() || store.isStale()) return null;",
    replace: "if (!isCurrent()) return null;"
  },
  {
    name: "sync sends an empty bankRevision",
    file: "src/client/state/sync.ts",
    search: 'url.searchParams.set("bankRevision", identity.contentRevision);',
    replace: 'url.searchParams.set("bankRevision", "");'
  },
  {
    name: "sync does not merge the server's records",
    file: "src/client/state/sync.ts",
    search: "const { changed } = store.mergeRemote(remote.value);",
    replace: "const { changed } = { changed: false };"
  },
  {
    name: "progress save overwrites corrupt localStorage",
    file: "src/client/state/progress-store.ts",
    search: 'return "corrupt-storage";',
    replace: "void read;"
  },
  {
    name: "corrupt recovery continues after the active bank changes",
    file: "src/client/state/corrupt-recovery.ts",
    search:
      'const isCurrent = () => deps.isActive() && target.persist.kind === "corrupt-storage" && target.persist.text === text;',
    replace: "const isCurrent = () => true;"
  },
  {
    name: "sample rotation off -> on keeps sampleNumber 0",
    file: "src/client/core/card.ts",
    search: "return saved && saved <= count ? saved : nextSampleForRecord(context.record, count);",
    replace: "return saved !== undefined && saved <= count ? saved : nextSampleForRecord(context.record, count);"
  },
  {
    name: "410 on GET hides reload prompt",
    file: "src/client/state/sync.ts",
    search: 'if (response.status === 410) return err({ kind: "reload-required", request: "GET" });',
    replace: 'if (response.status === 410) return err(failed("unavailable"));'
  },
  {
    name: "Start fresh leaves app keys behind",
    file: "src/client/state/device-key.ts",
    search: "const cleared = clearAppKeys(storage, keys.prefix);",
    replace: 'const cleared = clearAppKeys(storage, "\\0");'
  }
] as const;

type Mutation = (typeof mutations)[number];
interface SuiteResult {
  failing: number;
  passed: number;
  skipped: number;
  errors: string[];
}

const decodePlaywrightReport = object({
  stats: object({ expected: integer, unexpected: integer, flaky: integer, skipped: integer }),
  errors: array(object({ message: optional(text) }))
});

process.chdir(repoRoot);
const configFile = path.join(repoRoot, "vite.config.ts");
let scratch = "";
process.on("SIGINT", () => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  process.exit(130);
});

const occurrences = (text: string, search: string) => text.split(search).length - 1;

/** Applies the mutation while Vite reads the source, so the checkout itself is never modified. */
function mutationPlugin(mutation: Mutation, hits: { count: number }): Plugin {
  const target = path.join(repoRoot, mutation.file);
  return {
    name: "verify-mutation",
    enforce: "pre",
    transform(code, id) {
      if (id.split("?")[0] !== target) return null;
      if (!code.includes(mutation.search)) this.error(`${mutation.file} reached the build without the search string`);
      hits.count += 1;
      return { code: code.replace(mutation.search, () => mutation.replace), map: null };
    }
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("no free port"));
      });
    });
  });
}

function parseReport(report: string, stderr: string): SuiteResult {
  const decoded = decodeJson(readFileSync(report, "utf8"), decodePlaywrightReport);
  if (!decoded.ok) throw new Error(`Playwright wrote an invalid report: ${stderr.trim() || decoded.error.message}`);
  const { stats, errors } = decoded.value;
  return {
    failing: stats.unexpected + stats.flaky,
    passed: stats.expected,
    skipped: stats.skipped,
    errors: errors.map(error => error.message ?? "unknown error")
  };
}

function runSuite(url: string, directory: string): Promise<SuiteResult> {
  const report = path.join(directory, "report.json");
  const args = [playwrightCli, "test", "--reporter=json", `--output=${path.join(directory, "results")}`];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...args, "--update-snapshots=none"], {
      cwd: repoRoot,
      env: { ...process.env, E2E_BASE_URL: url, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2_000);
    });
    child.once("error", reject);
    child.once("close", () => {
      try {
        resolve(parseReport(report, stderr));
      } catch {
        reject(new Error(`Playwright wrote no report: ${stderr.trim() || "no output"}`));
      }
    });
  });
}

/** Builds into a temp outDir, serves it on a free port and runs the whole suite against it. */
async function check(mutation?: Mutation): Promise<SuiteResult> {
  scratch = mkdtempSync(path.join(os.tmpdir(), "verify-mutation-"));
  const outDir = path.join(scratch, "client");
  const hits = { count: 0 };
  try {
    await build({
      configFile,
      logLevel: "error",
      build: { outDir, emptyOutDir: true },
      plugins: mutation ? [mutationPlugin(mutation, hits)] : []
    });
    if (mutation && hits.count === 0) throw new Error(`${mutation.file} never reached the build`);
    const port = await freePort();
    const server = await preview({
      configFile,
      logLevel: "error",
      build: { outDir },
      preview: { host, port, strictPort: true, open: false }
    });
    try {
      return await runSuite(`http://${host}:${String(port)}`, scratch);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    scratch = "";
  }
}

const counts = ({ failing, passed, skipped }: SuiteResult) =>
  `${String(failing)} failing, ${String(passed)} passed, ${String(skipped)} skipped`;
const seconds = (since: number) => `${String(Math.round((Date.now() - since) / 1000))} s`;

const invalid = mutations.flatMap(mutation => {
  const found = occurrences(readFileSync(path.join(repoRoot, mutation.file), "utf8"), mutation.search);
  return found === 1
    ? []
    : [`error   ${mutation.name}: search string found ${String(found)} times in ${mutation.file}`];
});
if (invalid.length) {
  console.log(invalid.join("\n"));
  process.exit(1);
}

let started = Date.now();
const control = await check();
if (control.failing || control.errors.length || !control.passed) {
  console.log(`error   control (no mutation): suite is not green, ${counts(control)} ${control.errors.join("; ")}`);
  process.exit(1);
}
console.log(`ok      control (no mutation): ${counts(control)} (${seconds(started)})`);

let missed = 0;
for (const mutation of mutations) {
  started = Date.now();
  try {
    const result = await check(mutation);
    const caught = result.failing > 0;
    if (!caught) missed += 1;
    const note = result.errors.length ? ` [runner errors: ${result.errors.join("; ")}]` : "";
    console.log(`${caught ? "caught " : "MISSED "} ${mutation.name}: ${counts(result)} (${seconds(started)})${note}`);
  } catch (error) {
    missed += 1;
    console.log(`error   ${mutation.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (missed) process.exitCode = 1;
