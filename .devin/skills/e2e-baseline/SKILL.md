---
name: e2e-baseline
description: Run the Playwright characterization suite against the frozen baseline build, fix test-side bugs until it is green three times in a row, and report concisely.
agent: e2e-tester
model: gpt-6-luna-xhigh-priority
---

# Make the characterization suite green on the frozen baseline

Repository: `/Users/davidhaase/entrepreneurship-exam-study`. The suite in `tests/e2e/` plus `playwright.config.ts` was written from source reading and has never been run successfully. It characterizes the current app; a later refactor must pass the same suite unchanged. The baseline is the source of truth.

## Setup

- The frozen baseline is served at `http://127.0.0.1:4101` (the config default). Check it with `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:4101/`. If it is down, start it in the background from `/tmp/eship-baseline` with `node scripts/preview.mjs 4101`.
- The client source is `/tmp/eship-baseline/app.html`. It is 3.7 MB with huge base64 lines: never `cat` it. Use `rg -n` with a pattern, or `sed -n 'A,Bp'` on line ranges you found with `rg`.
- Run Playwright with `npx playwright test --reporter=line > /tmp/e2e-run.log 2>&1`, then read `tail`/`rg` excerpts of the log. Use `--grep` or a single spec file while fixing one test. Do not paste whole logs into your context.

## Steps

1. `npx playwright test --update-snapshots` once to create baseline screenshots (some already exist from an interrupted run; they get overwritten when different).
2. Fix failing tests until everything passes. Then run the full suite without `--update-snapshots` three times in a row; all three must pass with 0 retries (64 runs, the sidebar test skips on mobile).
3. If a run is flaky, find the root cause (missing wait on a response, request, storage value or DOM state) and fix it. No fixed sleeps / `waitForTimeout`.

## Rules

- Only edit `tests/e2e/**` and `playwright.config.ts`. Do not touch `src/`, `server/`, `scripts/`, `content/`, `netlify/`, `aws/`, configs, or `/tmp/eship-baseline`. Another agent is editing server code in parallel.
- Never weaken an assertion to make it pass. When the baseline behaves differently from what a test expected, change the expectation to the exact observed baseline behavior (exact text, exact count) and keep it as strict as before. Do not replace exact values with loose regexes, `toBeTruthy`, or removed checks. Removing a test is only acceptable if it cannot be made deterministic; say so in the report.
- If observed baseline behavior looks like a product bug, keep asserting the baseline behavior and list it in the report.
- Keep the deterministic setup: fixed clock, seeded `Math.random`, clipboard stub, reduced motion.
- Match the existing code style (2 spaces, double quotes, semicolons, no trailing commas).
- No git commands other than `git status`/`git diff`.

## Report (keep it under 40 lines)

- Final result of each of the three full runs (passed/failed/skipped counts).
- Per test file: what you changed and why, one line each.
- Product bugs or suspicious baseline behavior you observed, with test name and evidence.
- Anything left unresolved.
