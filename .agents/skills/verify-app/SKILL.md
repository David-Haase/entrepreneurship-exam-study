---
name: verify-app
description: Prove a user journey or browser regression the existing CI does not establish, using an isolated exam-study build.
---

# Verify the exam-study app

Name the behavior and look for the matching assertion in [the feature map](features/README.md). If existing CI on the candidate proves it, use that result. For a gap that needs the browser, run or extend the nearest journey. Write a one-off drive when the evidence would be useful and a permanent case would overlap the suite. For Netlify, Lambda or S3 proof, follow the [release runbook](../../../docs/deployment.md).

An **instance** is this checkout built by Vite into a private outDir and served by `vite preview` on one port, with the in-memory `/api/progress` from `scripts/vite/progress-api.ts`. A **drive** is a Playwright spec that walks one user path on an instance. A **run** is one `.evidence/<run-id>/` directory holding the drives and their proof.

Every URL you drive is `http://127.0.0.1:<port>`; production (Netlify, Lambda, S3) stays out of reach. The default port is 4180. Ports 4101 (frozen baseline of the old app) and 4173 belong to other people: give every helper `--port N` when 4180 is taken. Run the helpers with Node 22 (`.nvmrc`).

## 1. Launch

```sh
node scripts/verify/serve.ts start --port 4180
```

- Builds the checkout into `node_modules/.cache/verify-app/<port>/client` (`dist/` and servers reading it stay untouched), starts `vite preview` detached, records its pid in `server.json` beside the build, then waits until doctor passes.
- Ready means usable: `start` prints `ready: ok http://127.0.0.1:<port> …` only after the doctor checks below pass. Any failure prints one `serve:` line naming the log.
- Empty state: a new process starts with an empty progress store. Each Playwright browser context starts with empty storage and a new random device key, so drives on one instance stay apart while server-side profiles accumulate. Restart the instance when a claim needs an empty server.
- `start` refuses a port that is already in use, including by our own running instance: stop that instance first. `--no-build` reuses that port's last private build after a crash if the recorded build inputs still match.
- Teardown is section 5. `npm run dev` (HMR) serves the same app for humans; drive the preview build, which is what Netlify serves.

## 2. Doctor

```sh
node scripts/verify/doctor.ts --port 4180
```

Read-only. Prints `ok …`, or exits 1 with `doctor: <reason>` and the fix. It checks the preview PID and port, the app and its static bundle, the current bank revision, and that `/api/progress` without auth returns 401. It compares recorded build and server input fingerprints so removed inputs also make a preview stale. `drive.ts` runs it before every drive.

## 3. Drive

1. Create the run: `RUN=.evidence/$(date +%Y%m%d-%H%M%S)-<feature>; mkdir -p "$RUN"`.
2. Read the feature's file in [`features/`](features/README.md): its journeys, selectors and gotchas.
3. Write `"$RUN/<name>.spec.js"` (or `.spec.ts`), plain ESM JavaScript or TypeScript (`.evidence/` is outside lint, typecheck and git). Import `test`, `expect` and helpers from `../../tests/e2e/fixtures.ts`; read that file for the helper list. Its `test` gives the suite's deterministic browser: clock fixed at 1 Dec 2026 10:00 Berlin, seeded `Math.random`, quick tour marked seen (`test.use({ tourSeen: false })` for a first run).
4. Run it: `node scripts/verify/drive.ts "$RUN/<name>.spec.js" --port 4180 --project=desktop`. Without `--project` both suite projects run (desktop and mobile); further arguments go to `playwright test`.

Done when the drive passes and every claim it makes is an `expect` on what the user sees or on a recorded side effect. A drive that fails because the app lacks a precondition stays failed: record the reason in the feature's `Gotchas`.

The existing suite against an instance: `E2E_BASE_URL=http://127.0.0.1:4180 npx playwright test --reporter=list --output "$RUN/suite" --update-snapshots=none` (the flags keep the shared `test-results/`, `playwright-report/` and snapshot baselines untouched). Use a literal loopback IP address for `E2E_BASE_URL`.

For exploration (never proof), `agent-browser` drives a real browser with the real clock, where the first-run tour opens: `agent-browser --session verify-app open http://127.0.0.1:4180/`, then `snapshot -i`, `click <sel>`, `eval 'JSON.stringify(localStorage)'`, `screenshot "$RUN/explore.png"`.

## 4. Evidence

A **proof** shows the action, the resulting state and the side effects:

- **Real user path:** clicks, keys, file choosers and links as in the feature files. Set up state the way a user would; internal functions, `localStorage.setItem` and direct API writes are off-limits as setup (the fixture's clock, random seed and tour key are the exception).
- **Action and resulting state:** Assert visible text, `aria-*` state or focus as the claim requires. Keep screenshots when layout is the evidence.
- **Side effects:** the localStorage record (`savedProgress`), the request the app sent (`page.waitForRequest` with `isProgressCall`, then `expectProgressRequest` and `postDataJSON()`), what the server holds (`serverProgress(request, await deviceKey(page))`), downloads (`downloadJSON`). Write them with `testInfo.outputPath("side-effects.json")`.
- **Mocks** only where production also isolates: the clipboard (`stubClipboard`). The local `/api/progress` runs the real proxy and API code over a memory store; the Netlify-to-Lambda transport and S3 stay unexercised, so a claim about them needs other proof.

The run keeps the drive, doctor result and test report. Retain the screenshots, traces or side-effect files that explain the result. Done when each claim maps to an action and the result a user or other caller can observe.

## 5. Cleanup

```sh
node scripts/verify/serve.ts stop --port 4180
agent-browser --session verify-app close   # when you opened it
```

`stop` signals only the pid recorded in the pidfile (and its process group), after checking it is still our `vite preview`; it removes the private build and the pidfile and keeps `server.log`. Clean up the same way after a failed iteration. The run directory is the evidence and stays. Done when `node scripts/verify/serve.ts status --port 4180` prints `not running`, `lsof -nP -iTCP:4180 -sTCP:LISTEN` prints nothing you started, and `ls "$RUN"` still lists the evidence.

## 6. Helpers

- `node scripts/verify/serve.ts start|stop|status [--port N] [--no-build]`: instance lifecycle (sections 1 and 5); `status` prints the pid, log and doctor line.
- `node scripts/verify/doctor.ts [--port N]`: the health check (section 2).
- `node scripts/verify/drive.ts <spec.js> [--port N] [playwright args]`: doctor, then `playwright test` on one drive with `scripts/verify/playwright.drive.config.ts` (the suite's config with trace and screenshots on and output in the run).
- `npm run verify:mutations -- --list` lists cases. Use `npm run verify:mutations -- --case "first review interval 2 -> 3 days"` to run a case and its control against the designated test. Omit `--case` for a deliberate full-suite audit. The checker prints `caught` with the failed assertion and fails on a miss, runner error or flaky result.
- `scripts/verify/lib.ts`: shared pidfile, port and doctor code.

Use the mutation check when you need to establish that the suite detects a specific regression. An `error` line saying a search string was found 0 or 2 times means the code moved: point the mutation at the equivalent code, keeping the same break. A `MISSED` line is a gap in the suite; report it.

Keep the feature map honest with `/verify-app-maintain`.
