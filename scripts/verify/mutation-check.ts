import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { build, preview, type Plugin } from "vite";
import { host, playwrightCli, repoRoot } from "./lib.ts";

// Usage: node scripts/verify/mutation-check.ts
// Each mutation is one deliberate source break. The e2e suite must fail on every one; `search` must match its file
// exactly once, so a refactor that moves the code turns into an error instead of a silent pass.
const mutations = [
  {
    name: "first review interval 2 -> 3 days",
    file: "src/client/main.js",
    search: "[2, 4, 7, 14, 21]",
    replace: "[3, 4, 7, 14, 21]"
  },
  {
    name: "sync progressVersion 6 -> 5",
    file: "src/client/main.js",
    search: 'searchParams.set("progressVersion", "6")',
    replace: 'searchParams.set("progressVersion", "5")'
  },
  {
    name: "shuffleOptionOrder skips the last swap",
    file: "src/client/main.js",
    search: "order.length - 1; index > 0;",
    replace: "order.length - 1; index > 1;"
  },
  {
    name: "review-again announcement text",
    file: "src/client/main.js",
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
    file: "src/client/main.js",
    search: "if (uploaded.status === 409) continue;",
    replace: "if (uploaded.status === 409) break;"
  },
  {
    name: "sync no longer recognises a 410",
    file: "src/client/main.js",
    search: "if (uploaded.status === 410) {",
    replace: "if (uploaded.status === 411) {"
  },
  {
    name: "progress saves skip the cross-tab Web Lock",
    file: "src/client/main.js",
    search: "if (!navigator.locks) {",
    replace: "if (true) {"
  },
  {
    name: "no pending-progress copy while a save waits",
    file: "src/client/main.js",
    search: "if (needsSave) sessionStorage.setItem(pendingKey, progress);",
    replace: "if (false && needsSave) sessionStorage.setItem(pendingKey, progress);"
  },
  {
    name: "a reload ignores pending-progress",
    file: "src/client/main.js",
    search: "if (pending?.bankRevision === activeBankRevision) mergeStoredProgress(pending);",
    replace: "if (false && pending?.bankRevision === activeBankRevision) mergeStoredProgress(pending);"
  },
  {
    name: "other tabs' progress writes are ignored",
    file: "src/client/main.js",
    search: "if (event.key === storageKey || event.key === `${storageKey}/scenario-samples`) {",
    replace: "if (event.key === `${storageKey}/scenario-samples`) {"
  },
  {
    name: "other tabs' bank imports are ignored",
    file: "src/client/main.js",
    search: "if (event.key === customBankKey || event.key === null) {",
    replace: "if (event.key === null) {"
  },
  {
    name: "any non-empty pair link is accepted",
    file: "src/client/main.js",
    search: "const validLink = supplied !== null && syncKeyPattern.test(supplied);",
    replace: "const validLink = supplied !== null && supplied.length > 0;"
  },
  {
    name: "sync uploads despite an external bank revision",
    file: "src/client/main.js",
    search: "if (!isCurrent() || blockedByExternalRevision) return;",
    replace: "if (!isCurrent()) return;"
  },
  {
    name: "sync sends an empty bankRevision",
    file: "src/client/main.js",
    search: 'endpoint.searchParams.set("bankRevision", embeddedBank.revision || "");',
    replace: 'endpoint.searchParams.set("bankRevision", "");'
  },
  {
    name: "sync does not merge the server's records",
    file: "src/client/main.js",
    search: "const { changed } = mergeProgress(remote.records);",
    replace: "const { changed } = { changed: false };"
  }
] as const;

type Mutation = (typeof mutations)[number];
interface SuiteResult {
  failing: number;
  passed: number;
  skipped: number;
  errors: string[];
}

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
        const { stats, errors } = JSON.parse(readFileSync(report, "utf8")) as {
          stats: { expected: number; unexpected: number; flaky: number; skipped: number };
          errors: { message?: string }[];
        };
        resolve({
          failing: stats.unexpected + stats.flaky,
          passed: stats.expected,
          skipped: stats.skipped,
          errors: errors.map(error => error.message ?? "unknown error")
        });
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
