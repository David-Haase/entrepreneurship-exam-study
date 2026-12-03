---
name: e2e-new-build
description: Tighten the Playwright characterization suite (lint, announcement assertions, mutation check), then run it unchanged against the new Vite build and report every difference from the frozen baseline with evidence.
agent: e2e-tester
model: gpt-6-luna-xhigh-priority
---

# Tighten the suite, then compare the new build with the baseline

Repository: `/Users/davidhaase/entrepreneurship-exam-study`. `tests/e2e/` + `playwright.config.ts` characterize the frozen baseline (commit b773c7e) served at `http://127.0.0.1:4101`; the suite and its screenshots are green there 3/3. The new build (Vite, `src/client/`, content in `content/courses/tum-entrepreneurship/`) must pass the same suite unchanged.

## Ground rules

- Edit only `tests/e2e/**` and `playwright.config.ts`. Never edit app code (`src/`, `scripts/`, `content/`, `vite.config.ts`, `netlify/`, `aws/`) or configs; another agent works on server code in parallel.
- Never weaken an assertion. Never run `--update-snapshots` against anything except the baseline at :4101.
- If the baseline server is down: `cd /tmp/eship-baseline && node scripts/preview.mjs 4101` in the background.
- The baseline client source is `/tmp/eship-baseline/app.html` (3.7 MB, huge base64 lines): never `cat` it; use `rg -n` and `sed -n 'A,Bp'`. The new client source is `src/client/main.js` (the same script, moved verbatim).
- Keep logs out of your context: `npx playwright test --reporter=line > /tmp/e2e-<name>.log 2>&1`, then read `tail`/`rg` excerpts.
- Code style: 2 spaces, double quotes, semicolons, no trailing commas, 120 columns (`npx prettier --check tests/e2e playwright.config.ts`).
- No git commands other than `git status` / `git diff`.

## Step 1: lint

`npx eslint tests/e2e playwright.config.ts` reports about 89 errors (restrict-template-expressions, no-non-null-assertion, no-unsafe-*). Fix them properly (typed helpers, explicit checks, `String(...)`), without changing what any test checks. `npx tsc -p tsconfig.e2e.json --noEmit` must stay clean. Re-run the suite on the baseline afterwards: still green.

## Step 2: close the announcement gap

A mutation check showed the suite does not notice when the screen-reader announcement "Review again later in this session." changes. Add assertions on the live-region text (`#announcement`, check the markup for other `aria-live` regions) at the points where the app announces something during existing test flows (for example Review again, park/unpark, sync messages). Use exact strings observed on the baseline. Suite green on the baseline.

Then run `/tmp/eship-mutants.sh` (about 1–2 minutes; it serves 5 deliberately broken baselines on port 4102 and runs the suite against each). Every mutant must now show failures, including `feedback-text`. Paste its 5 summary lines into your report.

## Step 3: run against the new build

1. `npm run build` (output `dist/client`).
2. Serve it in the background: `npx vite preview --host 127.0.0.1 --port 4173 --strictPort`. The preview server mounts a local in-memory `/api/progress`.
3. `E2E_BASE_URL=http://127.0.0.1:4173 npx playwright test --reporter=line > /tmp/e2e-new.log 2>&1`.
4. For every failure, find the concrete difference: compare the same request, DOM state, storage value or screenshot on :4101 and :4173 (curl both, or a small Playwright script under /tmp). Screenshot diffs are in `test-results/`; look at the diff image before concluding.
5. Do not fix the app. Report each difference with evidence and your best guess at the responsible file (`src/client/...`, `scripts/vite/...`, `vite.config.ts`).
6. Stop the preview server when done.

## Report (under 50 lines)

- Step 1: lint result; anything you could not fix without changing behaviour.
- Step 2: assertions added (file, what), the 5 mutant summary lines.
- Step 3: pass/fail counts on the new build; for each failing test: test name, project, exact expected vs actual, evidence, suspected cause.
- Anything flaky or unresolved.
