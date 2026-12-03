# Restructure status

Live tracker for the `restructure/architecture` branch. Updated at every checkpoint; removed when the branch merges.

**Updated:** 2026-12-03 20:37 CET

**Production:** untouched. Nothing committed, pushed or deployed yet. Lambda redeploys only with David's go-ahead.

## Done

- Live setup confirmed (Netlify site + function, private Lambda, S3) and frozen baseline running at `http://127.0.0.1:4101`.
- Stack and backend decisions D1–D12 ([decisions.md](decisions.md)), audited by Gemini 4 Neon High.
- Content moved out of `app.html` into `content/courses/tum-entrepreneurship/`; markup, CSS and script moved verbatim into `src/client/`. Vite build output matches the baseline byte for byte for all content and binaries, and in markup and CSS semantics.
- Tooling: TypeScript configs, ESLint, Prettier, EditorConfig, `.nvmrc`, Playwright.
- Sites/Worker/D1 files deleted.
- Characterization suite: 64 runs (32 tests × desktop/mobile, 1 skip), 43 screenshots, green 3 times in a row on the baseline with 0 retries (run by Luna XHigh Fast).
- Mutation check of the suite against deliberately broken baselines:

  | Break                                              | Caught?                                          |
  | -------------------------------------------------- | ------------------------------------------------ |
  | First review interval 2 → 3 days                   | yes, 14 failures                                 |
  | Sync `progressVersion` 6 → 5                       | yes, 2 failures                                  |
  | Option shuffle skips one swap                      | yes, 10 failures                                 |
  | "Review again later in this session." text changed | yes after adding announcement checks, 2 failures |
  | Answer-row padding changed                         | yes, 9 failures                                  |

- Backend in strict TypeScript (agent `efa55270`): shared progress core, Netlify and Lambda adapters, in-memory store, Lambda bundle script, 22 server tests (re-run by me: all pass, typecheck and lint clean). Old and new code were compared on about 100k random requests: identical except the two deliberate changes (D12). Built Lambda bundle imports and answers under Node 22.

- New Vite build (code still moved verbatim, new backend behind a local in-memory API) passes the full suite like the baseline: 65 passed, 1 skipped, all screenshots identical. The one difference found (missing `Accept-Ranges` on HEAD in Vite's local server; production sends it) is fixed in `scripts/vite/course-content.ts`.
- Local `/api/progress` (in-memory) in `npm run dev` and `npm run preview`; Netlify build command is now `npm run build`; immutable caching only for `/static/*`.
- Suite tightened by Luna: lint-clean, announcement assertions added; the mutation check now catches all 5 deliberate breaks.

- Gemini backend audit fixed (agent `9d19ca05`): Netlify bundle now ships the pinned AWS SDK and is tested end to end, Lambda bundle tested against an S3 stub with conditional writes, hardening, 39 server tests (re-run by me with typecheck and repo-wide lint: all clean). Its new tests for legacy proxy paths go away in phase C.
- `AGENTS.md` (working rules after D16, autonomy boundary, repo facts) and `CLAUDE.md` (imports AGENTS.md).

## In progress

- Verification agent `fc5501c4`: `verify-app` skill, feature map, `scripts/verify/` tools (serve, doctor, mutation check), proof run.

## Next, in order

1. Verification skill and tools (agent running); prove them, add the npm scripts.
2. Split `main.js` into typed `core/`, `state/`, `ui/` modules with the D16 constraints, deleting phase-A legacy (D15) instead of porting it. Course metadata moves to `course.json`; unit tests for `core/`. Suite green after each step.
3. Delete `app.html`, `scripts/build.mjs`, `scripts/preview.mjs`, `course-pdfs/`.
4. Phase C clean-cut release on the branch: content update (D14, C4, C8), one-rule server, migration-dependent fallbacks removed, S3 migration script with dry run, D13 and the F1/F4/F5 fixes, deliberate e2e updates.
5. Cut the e2e suite down to lean user journeys (D17); it must still catch every mutation.
6. Docs (README, deployment, content authoring) and CI.
7. Gemini audit of the whole branch, Luna verification pass, commits in logical steps; deploy and migration only with David.

## Needs David

- Later, before phase C ships: review the rewritten explanations of the 3 formerly disputed questions (D14), and the go-ahead for the S3 migration after its dry run (D15).
- Problems and bug candidates, grouped by cause: [findings.md](findings.md).

## Agent log

| Agent                | Model                                  | Task                            | Result                                                                                    |
| -------------------- | -------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------- |
| architecture-auditor | Gemini 4 Neon High                     | Stack and architecture audit    | Agreed with D1–D3; flagged fingerprint, random-order, Blobs-credential and bundling risks |
| behavior inventory   | fallback model (Luna unavailable then) | Catalog of current behavior     | Source-only catalog; bug candidates above                                                 |
| `12ab96ad`           | default                                | Write e2e suite                 | 32 tests; could not run them                                                              |
| e2e-baseline skill   | Luna XHigh Fast                        | Run suite on baseline           | Green 3/3, no edits needed                                                                |
| `efa55270`           | default                                | Backend restructure             | Done; checks re-run by me                                                                 |
| architecture-auditor | Gemini 4 Neon High                     | Backend code audit              | Parity confirmed; 4 fixes before commit (agent `9d19ca05` fixing)                         |
| e2e-new-build skill  | Luna XHigh Fast                        | Tighten suite, run on new build | Lint-clean, all 5 mutants caught; 1 local-server header difference, fixed                 |
| architecture-auditor | Gemini 4 Neon High                     | Inventory of compatibility code | 27 mechanisms, coupling traps, migration plan (findings.md, D15)                          |
