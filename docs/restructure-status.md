# Restructure status and handoff

Live tracker for the `restructure/architecture` branch; removed when the branch merges. Written as a handoff: a new agent can start here.

**Updated:** 2026-12-03 23:00 CET · **Production:** untouched. Nothing pushed, deployed or migrated.

## Start here

1. **Finish step 1.** Its agent (Claude, id `205c2de9`) may still be running or may have stopped with the previous session; its report is lost either way. Run `git -C /private/tmp/eship-wt-step1 status` and look at the diff. If an agent is still writing there, wait. Otherwise brief one new agent to finish step 1 in that worktree from what exists (plan step 1, `docs/reviews/2026-12-03-client-state-sync.md`, the quality bar below), then follow "How a step runs" from point 3.
2. Then steps 2 and 3, the consolidated review, and the open items below.

## Where we are

The foundation, backend and tests are done. The client (`src/client/main.js`, the original app) is being rewritten into strict TypeScript in **three direct steps** ([client-split-plan.md](client-split-plan.md), decision D18):

| Step | Scope                                                                                                                                                                                 | State                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Data, storage and sync core (`core/` decoders, bank index, records + one merge engine, tab view; `state/` storage + Web Locks, preferences, bank loader, progress store, sync client) | **In progress, uncommitted** in worktree `/private/tmp/eship-wt-step1` (branch `restructure/client-step1`, `E2E_PORT=4181`). At 23:05: `core/schemas.ts`, `core/bank-schema.ts`, `core/records.ts` written, `core/types.ts` changed; the `state/` modules, wiring `main.js`, unit tests and lint rules not yet. Brief: review `2026-12-03-client-state-sync.md` + plan step 1 |
| 2    | Study screen: study actions + `dispatch`, pure view model, dumb renderers, slides, shortcuts, render loop and screen registry                                                         | Next, after step 1                                                                                                                                                                                                                                                                                                                                                            |
| 3    | Progress + chart, Parked, Settings, Devices, Tour, layout, bootstrap; `main.ts` replaces `main.js` (deleted); drop the client lint ignore                                             | After step 2                                                                                                                                                                                                                                                                                                                                                                  |

Then: **one** consolidated code review (Gemini, `architecture-auditor` profile) of the whole client, fix its findings, then phase C (below).

Design input for steps 2 and 3: the plan's target design plus the code-quality reviews in [reviews/](reviews/) (snapshots of `main.js` at `5d7ffbd`; line numbers refer to that commit): `2026-12-03-client-study.md` for step 2, `2026-12-03-client-screens.md` for step 3.

## How a step runs (keep it this lean)

1. `git worktree add -b restructure/client-stepN /private/tmp/eship-wt-stepN HEAD && cp -cR node_modules /private/tmp/eship-wt-stepN/` (a copy, not a symlink: the Netlify bundle test breaks on symlinked `node_modules`).
2. One `subagent_general` agent, background, briefed with: the worktree, its own `E2E_PORT` (4181+), AGENTS.md, the plan, the review file for its area, the quality bar, "no git write commands", "no edits to `tests/e2e/**` snapshots", and to report the mutation strings in `scripts/verify/mutation-check.ts` that no longer match.
3. While working the agent runs typecheck, lint, `npm test` and the relevant specs only; once at the end `E2E_PORT=… npm run check`.
4. Coordinator: commit in the worktree, `git cherry-pick` onto `restructure/architecture`, retarget the mutation strings to where the code moved, run `npm run check` and `npm run verify:mutations` (about 7 minutes, all 16 breaks must be caught), commit, start the next step.

No planning or review rounds between steps.

## Quality bar (D18, enforced by ESLint)

Functions ≤ 50 lines (skip blanks and comments), complexity ≤ 10, ≤ 25 statements, ≤ 4 parameters, nesting depth ≤ 3, nested callbacks ≤ 3, no empty or comment-only `catch`, files ≤ 350 lines. Tests outside `tests/e2e`: functions ≤ 80 lines (this supersedes the plan's 50 for `tests/unit`). Never disable a rule inline; split instead (thin factories: module-scope helpers + a wiring-only factory). No module-level mutable state, no silent catch, unreadable stored progress is never overwritten, zero-dependency decoders for every untrusted shape (no new runtime dependency without David).

## Commits on the branch (oldest first)

`f26b33e` Vite build and course folder · `5a819bc` TypeScript backend, Sites path removed · `f8d1e3d` Playwright suite · `d4b773b` docs and AGENTS.md · `e4cc367` pre-Vite build deleted · `5be4cf5` verify-app skill, full gate · `b00051d` README and CI · `0659f5b` two-tab specs · `0809e25` first split plan · `149eee2` protocol specs · `8f9834f` client lint guard rails, `core/types`, `core/fingerprint`, `core/dates` · `cdee930` parallel checkouts (`E2E_PORT`) · `5d7ffbd` `course.json` · `7b0f3a1` one-rule progress proxy (≈1,000 legacy lines deleted) · `6f2d0f6` slide-preview renderer in TypeScript (byte-identical, no Python) · `6d8f39d` backend and scripts at the quality bar · `961fe0c` sync and two-tab specs hardened, 16 mutations · `fa91ac1` three-step plan, D18

Verification at the last full run: at `961fe0c`: `npm run test:e2e` 81 passed, 1 skipped; 51 Node tests; all 16 mutations caught (hardening worktree, same tests)

## Open items, in order

1. Client steps 2 and 3, then the consolidated review and its fixes.
2. Small leftovers (do with step 3 or right after): `eslint.config.js` → `eslint.config.ts` (ESLint 10.15 loads it with the `unstable_native_nodejs_ts_config` flag on Node's built-in type stripping; set the flag in the `lint` script and note editor support); `exactOptionalPropertyTypes` and the type-assertion ban across `src/**` and `scripts/**` if step 1 did not finish them (the plan assigns them to step 1); a lint rule for comment-only `catch` blocks (`no-empty` misses them); delete `content/schemas/` and its mention in `docs/architecture.md` if step 1 did not; fix the plan's 50-line test limit to 80; `docs/findings.md`: C17/C22 phase disagrees with the plan and D15 (plan wins: phase C); D17 "agreed by" needs David's confirmation.
3. Phase C clean-cut release (D14, D15, plan §phase C): the 3 formerly disputed questions become normal scored questions (new bank revision; David reviews the explanations); `progressVersion` 7 with the client; settings pseudo-records out of `records`; S3 migration script with a dry run against copies of the 59 real profiles, then David's go-ahead; D13 (question order remembered like other settings); bug fixes F1 (shortcuts), F4 (sample rotation), F6 (stale tab told to reload, 410 on GET), F7 (start fresh, invalid resume link vs tour); the `Math.random` re-baseline with one reviewed screenshot re-record.
4. Cut the e2e suite to lean user journeys (D17); it must still catch every mutation. CI moves to Linux after the screenshot cut.
5. Deployment runbook (resources, IAM, deploy-preview check, rollback), final Luna verification pass, then deploy and migrate only with David.
6. Cleanup with David's OK: worktrees under `/private/tmp/eship-wt-*` and their branches (`restructure/server-phase-c`, `restructure/e2e-hardening`, `restructure/backend-quality`, `restructure/slides-ts`, `restructure/client-step1`) are all cherry-picked; `/private/tmp/eship-baseline` is the frozen original (serve with `node scripts/preview.mjs 4101` inside it) for comparisons.

## Working agreement with David (read before acting)

- **Code quality is the main goal**, not only structure: the code must be a good base to build on.
- **Speed and cost:** at most two expensive agents at once, no planning or review rounds between steps, one consolidated review at the end. The coordinator keeps its context lean and **does not read code itself**; reading, reviewing and investigating go to subagents.
- **TypeScript throughout.** No compatibility layers (D15): migrate once and delete the old path. Fix bugs found, recorded in `docs/findings.md`.
- **Tests:** written by Claude agents, not Luna; a new test counts only once it catches a deliberate mutation. Luna (`e2e-tester`, via a skill with `model: gpt-6-luna-xhigh-priority`) only runs and drives.
- **Autonomy** (AGENTS.md): commit freely on the branch. Ask David before pushing, merging, deleting branches, deploying, writing to S3, changing env vars or adding a runtime dependency.
- **Transparency:** short checkpoints (done / decisions / running / next / needs you); never go silent while agents run; say when compaction makes sense.

## Agents and models

- `subagent_general` runs on the coordinator's model (expensive); custom profiles with a pinned `model:` were not honoured in this session, except through a skill (`agent:` + `model:` frontmatter, foreground).
- `architecture-auditor` (Gemini 4 Neon High) works directly; use it read-only.
