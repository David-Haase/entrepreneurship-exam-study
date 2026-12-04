# AGENTS.md

Exam-study web app for the TUM Entrepreneurship course: a static Vite SPA on Netlify with one progress API (Netlify Function → private AWS Lambda → S3). `docs/architecture.md` has the layout, layer rules and contract; `docs/decisions.md` has every decision with its reason; `docs/findings.md` has known problems grouped by cause.

## How work is done here

- **Proof.** A change is done when you have driven it in the running app along the user's path and kept the evidence, with the `verify-app` skill. `npm run check` (format, lint, types, unit and server tests, build, browser suite) is the regression net around the proof; run `npm run verify:mutations` when you change tests, so the net is proven to catch breaks. Add a test when it would catch a real regression; a test that mirrors the implementation adds load and no confidence.
- **One current version.** The code serves exactly one app version, one stored-data format and one question-bank revision (D15). When a shape changes, migrate the data once and delete the old path in the same change; stale browser tabs get a 410 and reload.
- **Contract.** The bank fingerprint, storage key names, URLs and the S3 layout change only through a decision in `docs/decisions.md` and a planned release step. Every edit to `questions.json` is a new bank revision.
- **Constraints.** When the same mistake appears twice, make it impossible: a type, a lint rule, a test or a module boundary.
- **Findings.** Record a problem in `docs/findings.md` under its cause before fixing it, then fix the cause.
- **Tools.** An operation you need a second time becomes a script under `scripts/`, with its invocation written where agents look (a skill or this file).
- **Decisions.** Architecture and behaviour decisions go into `docs/decisions.md` with the reason and who agreed.

## Autonomy

| Proceed on your own                                                | Ask David first                                                                                                                   |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Code, tests, docs and config on a branch, proven with `verify-app` | Anything that writes to production: Netlify deploys, Lambda updates, S3 writes and migrations, environment variables, credentials |
| Local servers, builds, read-only inspection of AWS and Netlify     | Pushing, merging, rewriting git history, deleting branches                                                                        |
| Dev dependencies pinned to a version published at least 7 days ago | New runtime dependencies; user-visible behaviour changes (record them in `docs/decisions.md`)                                     |

Before an irreversible step: a dry run and a named recovery path (S3 object versions, the previous Lambda version, Netlify's previous deploy).

## Facts the files don't tell you

- Node ≥ 22.18 runs `.ts` directly (`node file.ts`, `node --test`); scripts and tests have no transpile step.
- ESLint loads `eslint.config.ts` via Node's native type stripping (`npm run lint` passes `--flag unstable_native_nodejs_ts_config`).
- CSS ships unminified on purpose (D8).
- The e2e suite pins the clock and seeds `Math.random`; adding, removing or reordering `Math.random` calls changes option order and screenshots.
- The Netlify function ships `@aws-sdk/client-lambda` because `netlify.toml` lists it under `included_files`; `tests/server/netlify-bundle.test.ts` guards that list.
- Background subagents can use only the tools allowed in `.devin/config.local.json` (local, gitignored).

## Agents

- Architecture and code audits: the `architecture-auditor` profile (Gemini 4 Neon High).
- Browser verification and e2e runs: the `e2e-tester` profile (GPT-6 Luna XHigh Fast), driving the app through `verify-app`.
