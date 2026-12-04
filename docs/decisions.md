# Architecture decisions

One entry per decision: what was chosen, why, what was rejected, and its state on the `restructure/architecture` branch. New decisions are appended; superseded ones are marked, not deleted.

| #   | Decision                                                                        | Agreed by                                   | State                                                                                                    |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| D1  | Strict TypeScript + Vite, no UI framework for now                               | David, architecture audit                   | Done: strict TS client (`core/`, `state/`, `ui/`) and Vite build; `main.js` deleted                      |
| D2  | Keep Netlify Function → private Lambda → S3                                     | David, architecture audit                   | Backend rewritten in TS; 22 server tests pass; audit pending                                             |
| D3  | No infrastructure-as-code yet; document AWS resources instead                   | Architecture audit                          | [Release and rollback runbook](deployment.md)                                                            |
| D4  | Remove the ChatGPT Sites / Cloudflare Worker / D1 path                          | David (migration done, site down)           | Files deleted on branch                                                                                  |
| D5  | One content folder per course; course metadata outside the bank                 | David, architecture audit                   | Done (`course.json` via `virtual:course`); bank-field removal waits for phase C                          |
| D6  | Compatibility contract is fixed (see architecture.md); narrowed by D15          | Architecture audit, David                   | Verified for content; enforced by tests                                                                  |
| D7  | Client layers core → state → ui, enforced by ESLint                             | Architecture audit                          | Done (`core/`, `state/`, `ui/` split and enforced by ESLint)                                             |
| D8  | Build output: `static/` for Vite files, CSS not minified                        | own finding                                 | Done                                                                                                     |
| D9  | TypeScript 6.0.3, strict settings, Node 22 runs `.ts` tests directly            | own decision                                | Done                                                                                                     |
| D10 | Lambda shipped as one esbuild ESM bundle                                        | Bundle audit                                | Script + smoke test written; no deploy without David's go-ahead                                          |
| D11 | Prove "nothing changed" with a characterization suite against a frozen baseline | own decision                                | Suite green 3/3 on baseline; mutation check 4/5                                                          |
| D12 | Only these deliberate behavior changes                                          | David (D4), own findings                    | See list below                                                                                           |
| D13 | "New question order" is remembered like the other settings                      | David                                       | After parity                                                                                             |
| D14 | Remove the "disputed" question category                                         | David                                       | After parity, as a content update                                                                        |
| D15 | No compatibility layers anywhere: one client version, one data format           | David, Compatibility inventory              | Phase A done (C5–C7, C9–C16, C24–C26 deleted) and server one-rule done; phase C clean-cut release next   |
| D16 | Proof-driven development after poteto's pstack                                  | David                                       | Verification skill + tools being built; rules in AGENTS.md                                               |
| D17 | Verification layout: one gate, each behaviour tested once at its lowest layer   | own decision (pending David's confirmation) | Browser suite reduced; CI on Ubuntu; all 21 deliberate breaks caught                                     |
| D18 | Refactor to a quality target, not a verbatim port                               | David                                       | Done: all 3 steps and consolidated review fixes landed; quality bar enforced on source and non-e2e tests |
| D19 | Study commands own preparation and the progress store owns durable writes       | David requested the refactor                | Read-only screen inputs and an explicit controller edit capability                                       |

## D1 Frontend stack

- **Chosen:** strict TypeScript, Vite for dev server and build, plain DOM modules.
- **Why:** the 3,250-line script is being split into modules anyway; types catch broken references and wrong progress-record shapes at the module boundaries. Vite needs no framework and handles TS natively.
- **Rejected:** Next.js. All state is client-side (localStorage + one API), so server rendering adds hydration problems and no benefit; it would also force a full rewrite. React/Svelte now: same rewrite risk. Keeping `core/` framework-free means a framework can replace one screen at a time later.
- **How the conversion stayed safe:** stage 1 moved code verbatim; stage 2 rewrote it into typed modules behind the same e2e suite (done, see D18).

## D2 Backend

- **Chosen:** keep the live topology. One shared TS progress core (`src/shared`, `src/server/progress`) with thin adapters for Netlify and Lambda, plus an in-memory store for local dev and tests.
- **Why:** it costs close to nothing, conditional S3 writes prevent lost updates, and Netlify's credentials can only invoke the Lambda, not read S3.
- **Rejected:** FastAPI (second language, no gain for one JSON document per user), DynamoDB (S3 already does the job), Netlify → S3 directly (loses the isolation).

## D3 Infrastructure

- **Chosen:** document the existing bucket, Lambda, IAM role and invoke-only user with exact policies, deploy and rollback steps.
- **Rejected for now:** Terraform/CDK/SAM. Importing live resources risks replacing them; they rarely change.

## D4 Sites removal

- Deleted: `worker/`, `drizzle/`, `.openai/hosting.json`, migration scripts and tests, the `--move-to` handoff build, the client's `moveToOrigin` path, the Netlify function's fallback to the Sites endpoint.

## D5 Course layout

- `content/courses/<course-id>/` holds the bank, scenario variants, retired-question list and public files (figures, slides, papers, previews).
- Lecture names, paper names and exam date live in `course.json` (loaded via `virtual:course`) instead of `questions.json`: any change to the served bank changes its fingerprint and resets saved progress.

## D7 Client layers

- `core/` pure logic, no DOM: bank identity, scheduling, sampling, option order, dates, progress merge.
- `state/` storage, sync client, shared app context.
- `ui/` one module per screen. `state` reaches the UI only through hooks, never by importing `ui/`.
- `src/server` and `src/shared` never import client code.

## D8 Build output

- Vite's generated files go to `/static/` because `/assets/` is already the product's figure path. Only `/static/*` gets immutable caching.
- CSS minification is off: the minifier dropped the Inter font licence and rewrote media queries into range syntax older Safari ignores. JS is still minified.

## D9 TypeScript conventions

- TS 6.0.3 pinned (typescript-eslint does not support TS 7 yet). `strict`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `.ts` import extensions.
- Node 22.18+ runs `.ts` tests directly with `node --test`; no test transpiler.
- Scripts are TypeScript too, with no Python or system tools. `scripts/render-slide-previews.ts` replaced the pypdfium2 + Pillow script: it renders with the PDFium WebAssembly build in `@hyzyla/pdfium` 3.0.0 and encodes with libwebp from `@jsquash/webp` 1.5.0, and reproduces all 160 committed previews byte for byte (the Python script, rerun with pypdfium2 5.15.2, reproduced 155). `@embedpdf/pdfium` 2.15.1 was rejected: its PDFium build differs in 155 of 160 previews. `tests/content/slide-previews.test.ts` fails when an upgrade of either package changes the output.

## D10 Lambda packaging

- `scripts/build-lambda.ts` bundles `aws/progress.ts` into `dist/lambda/aws/progress.mjs` (handler string `aws/progress.handler` unchanged) and zips it.
- The script prefers the SDK's ESM builds and adds a `createRequire` banner for SDK modules that still need CommonJS imports. `tests/server/lambda-bundle.test.ts` imports the built bundle to prove it loads.

- The Netlify function (V2 API) is always bundled by Netlify's NFT bundler, which leaves `@aws-sdk/*` out and relies on the copy built into the AWS Lambda runtime; that is how b773c7e ran. The function now ships the pinned `@aws-sdk/client-lambda` through `[functions] included_files` in `netlify.toml`, so production runs the version the tests run. `tests/server/netlify-bundle.test.ts` bundles with `@netlify/zip-it-and-ship-it` 16.6.0, unzips and invokes a local Lambda stub through the real SDK. Netlify's build uses its own bundler version, so the first deploy preview is the final check.

## D11 Verification

- Frozen baseline: commit `b773c7e` built in `/tmp/eship-baseline`, served at `http://127.0.0.1:4101`.
- Playwright suite (`tests/e2e`, 32 tests × desktop + mobile, 43 screenshots) with fixed clock, seeded `Math.random` and stubbed clipboard. The same suite must pass unchanged on the new build.
- The baseline suite included five deliberate breaks. D17 replaced the characterization suite after the rewrite.

## D12 Deliberate behavior changes

Only these; everything else must stay identical.

1. Netlify function returns 503 when the Lambda settings are missing, instead of silently falling back to the dead Sites database.
2. Bank IDs whose S3 key would exceed S3's 1024-byte limit get 400 instead of a 503 from S3. Not reachable with the current bank.
3. The `file://` standalone mode of `app.html` with the full embedded bank is dropped; production never served it.
4. Edge cases of the backend rewrite that production cannot reach, recorded for completeness:
   - the D1-only "frozen" 503 with `Retry-After: 30` is gone (the proxy still relays `Retry-After` from the Lambda);
   - the impossible 400 for a failed `JSON.stringify` is gone;
   - a non-object analytics field from storage is treated as empty instead of being indexed character by character;
   - malformed upstream analytics entries are skipped instead of causing 503; a 2xx `null` upstream body no longer throws;
   - a Lambda result with non-string headers is rejected with 503;
   - an over-long bank ID is rejected with 400 before the body is checked.
5. Unreadable stored progress under the profile key is logged and left untouched in `localStorage` instead of being overwritten with empty progress (`F10`, `tests/unit/progress-store.test.ts`, `tests/e2e/protocol-tabs.spec.ts`).

## D13 Question order setting

- **Chosen:** the "New question order" setting (Slide order / Shuffle within lectures) is remembered like the other settings instead of per tab.
- **Why:** it sits in Settings, next to settings that are remembered; per-tab storage resets it in every new tab and on other devices.
- **When:** after the new build matches the baseline, as its own change with a test.

## D14 No disputed category

- **Chosen:** S25-1, S25-16 and S25-19 become normal scored questions with the official answer, which the app already uses (checked against the S25 answer sheet). Their explanations are rewritten to explain the official answer; David reviews the text first. The client code for disputed questions (note, "Official key" labels, validation rules) is removed.
- **Why:** the exam key is the authority; "disputed" was the bank author's own judgement and kept 3 real exam questions out of scoring.
- **Cost:** a new bank revision. Progress on those 3 cards resets; open tabs have to reload. Progress on the other 498 questions is kept.

## D15 No compatibility layers

- **Chosen:** the code supports exactly one app version, one stored-data format and one question-bank revision at a time. No code paths for older clients, older stored progress, older browser storage or the old Sites origin, on the client, the server or in the content.
- **Why:** a reload on the main site loads the current app. Cloud progress is in one versioned S3 bucket and can be converted once while sync is paused.
- **What replaces the layers:**
  - Tabs running an older app: the server refuses them (410). Every app version since 1 Dec keeps unsynced changes in the browser and asks for a reload; after the reload the current app uploads them. This is the existing question-bank update mechanism, which stays.
  - Stored progress: migrated once by a script (dry run first; real run only with David's go-ahead; S3 versioning keeps every previous object version for rollback).
  - Browser copies of progress: the client keeps only records that belong to the current bank. One rule instead of per-version handling.
- **What stays, because it is current behaviour and not compatibility:** the bank-revision check with reload, conditional writes, and the existing storage key names and S3 layout. Renaming those would itself require migration code.
- **How:** legacy branches are not ported to TypeScript; they are deleted as each part is rebuilt. The e2e suite only exercises the current app with current data, so it stays the parity check.
- **Supersedes:** D6 (legacy clients 2–5 no longer supported), D12 item 4 (those edge cases disappear with the code).
- **The protocol rule:** reads are available to a valid key. A write needs the current progress version and course release revision, including when a user studies an uploaded bank. The proxy checks the browser's release and Lambda checks the invoking deployment's release. This protects the same cloud storage slot across a content-only update. Stale writes return 410 and the app asks for a reload. Keys are lowercase only (F5).
- **Two phases, one deployment:**
  - **Phase A** (during the TS split): delete everything invisible to current users and data (C5–C7, C9–C16, C24–C26 in `findings.md`). The e2e suite stays unchanged and proves it.
  - **Phase C** (clean-cut release): one bank revision for D14, C4 and C8 together; `progressVersion` 7; server reduced to the one rule (C1–C3, C23, C27); migration-dependent fallbacks deleted (C17–C21); the rollout copy C22 replaced; course content still in code (the `explanationForDisplay` cases, the tour sample question) moves into the content, and `title`, `examDate`, `lectureNames` and `sourceFiles` leave the bank so `course.json` is their only source; browser rule: keep only records whose id and signature match the current bank, tab view only from sessionStorage with a matching bank revision. The e2e suite is updated deliberately where the protocol and removed UI change.
- **S3 migration:** rewrite seven known signature aliases and remove the three exact signatures replaced by D14. Keep other valid records because an uploaded question set can share the course ID. Normalize the record shape and lift the old review and sample settings into current fields. Validate all objects before applying and write conditionally. Rehearse on private copies and pause all production writers for the approved migration. The [release runbook](deployment.md) covers the order and recovery.
- **Browser and offline files:** the app reads one current bank format. If a saved upload cannot be read, Settings lets the user download it before replacing it. The offline tools convert prior question sets and progress backups. David asked for the live code to have no compatibility paths after the switch.
- **Accepted loss:** unsynced changes on the 7 aliased cards, made in a tab that stays open across the deploy.

## D16 Proof-driven development

Adopted from Lauren Tan (poteto) and her pstack skills: trust comes from agents running the software, and the environment is sharpened until recurring mistakes are hard to make.

| Principle                                         | How this repo applies it                                                                                                                                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Done means observed in the running app            | `.devin/skills/verify-app`: launch, doctor, drive the user path, save evidence, clean up; a feature map per user-facing feature. The e2e suite is the regression net; a mutation check proves the net catches breaks. |
| Recurring operations become tools                 | `scripts/verify/` (serve, doctor, mutation check); skills say when to use them and how to judge the result.                                                                                                           |
| Recurring mistakes become constraints             | Layer import rules, size limits per file and function, randomness/clock/storage only via their modules, strict content schemas, contract tests for bank fingerprint, storage keys and URLs. Added in the TS split.    |
| Collect issues before fixing                      | `docs/findings.md`, grouped by cause.                                                                                                                                                                                 |
| Autonomy follows verifiability and recoverability | Agents act alone on reversible, proven changes; production, data and deploys need David (AGENTS.md).                                                                                                                  |
| Repeated corrections become rules                 | A correction David makes twice goes into AGENTS.md or a skill.                                                                                                                                                        |
| Review after the fact                             | Review landed changes for recurring mistakes a type, lint rule or test could prevent.                                                                                                                                 |

- `verify-app-maintain` keeps the feature map honest as the app changes.

## D17 Verification layout

- **Gate:** `npm run check` runs everything below except the mutation check. It passing means the change is formatted, follows the architecture rules, is typed, keeps the content contract, keeps the API contract and works for a user in a real browser. CI runs the same command.
- **Layers, each behaviour tested once, at the lowest layer that can observe it:**

  | Layer   | Tool                                 | Covers                                                                                                                    |
  | ------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
  | Static  | Prettier, ESLint, `tsc` (3 projects) | Format, layer boundaries and the D16 constraints, types and unused local bindings                                         |
  | Unit    | `node --test tests/unit`             | Pure `core/` logic with many cases: scheduling, merging, fingerprint, sampling, option order                              |
  | Content | `node --test tests/content`          | Strict course schemas, pinned bank fingerprint and signatures, every referenced figure, slide and paper exists            |
  | Server  | `node --test tests/server`           | API contract, conditional writes, both deploy bundles end to end against local stubs                                      |
  | User    | Playwright `tests/e2e`               | One spec per feature in the `verify-app` feature map, desktop and mobile, against the production build with the local API |

- `npm run verify:mutations` checks the browser suite. Each mutation must fail an assertion in its designated test, using the same test inventory as a passing control. Runner errors and flaky outcomes invalidate the run. Run it when tests or mutation targets change (AGENTS.md).
- **Live proof for new work:** an agent drives the change with `verify-app` and saves evidence. A journey worth keeping becomes an e2e spec.
- **Lean rules:** a test earns its place by failing on a plausible regression; tests that mirror the implementation get deleted.
- **After the restructure the characterization suite is cut down** (it exists to prove the new build is identical to the old one): about one spec per feature, 15–25 journeys that check what the user achieves (progress saved, card due again, resume link restores progress, settings kept). Elements are found by role and accessible name, not by id or CSS; wording is checked only where the words are the feature; a handful of layout screenshots at most; the mobile project runs only the specs whose behaviour differs on a phone. The baseline comparison setup and the one-off `e2e-baseline` / `e2e-new-build` skills are deleted. The cut-down suite must still catch every mutation in the mutation check. A deliberate behaviour change updates its spec in the same change.
- **Philosophy as checks:** layers and module size through ESLint; randomness, clock and storage only through their modules (lint); one current version through strict schemas; the contract through pinned content tests and the e2e protocol assertions.
- **Deploy previews:** a read-only smoke check. Playwright requires a literal loopback address because its journeys write progress and a deployed preview can write to the production bucket.

## D18 Refactor to a quality target, not a verbatim port

- **Chosen:** The client has one owner per piece of state, decoders at data boundaries, one progress merge engine, a pure study view model, a screen registry, and typed sync and storage results. The rewrite covered data and sync first, then Study, then the remaining screens and bootstrap. `main.ts` replaced `main.js` in the last step. Phase C covers the deliberate changes to storage, bank content and behavior.
- **Why:** David's top goal is code quality: a base that takes more courses, new features and redesigns. Reviews of `main.js` at `5d7ffbd` found problems a direct port would carry forward: 49 module-level variables without an owner, rendering that mutates state, draws random numbers and swaps globals for the tour preview, two diverging merge paths, 38 `catch` blocks of which most are silent and one lets the next save overwrite unreadable progress, hand-written validation at every boundary, five hard-coded mode switches, functions of up to 161 lines. Split verbatim, that coupling would spread over some 40 files and be frozen behind types. The first draft paired a move commit with a refactor commit in 12 steps; David chose three direct steps for speed and cost, with the invariants in the plan, the e2e suite and the mutation check carrying the parity proof.
- **Open questions of the plan (agreed: David):**
  1. Validation: own zero-dependency decoders for client and scripts; the two JSON Schema files under `content/schemas/` are deleted, so there is one source of truth.
  2. Unreadable stored progress is never overwritten, starting in step 1; the visible warning comes in phase C.
  3. The `Math.random` re-baseline (shuffle at session build, a fixed tour demo session) happens in phase C, with one reviewed screenshot re-record.
  4. No per-course storage keys until a second course exists: a new course gets new keys and the current one keeps its keys, so nothing migrates.
- **Quality bar (ESLint):** `max-lines-per-function` 50 (blank lines and comments skipped), `complexity` 10, `max-statements` 25, `max-params` 4, `max-depth` 3, `max-nested-callbacks` 3, `no-empty` with `allowEmptyCatch: false` (plus no comment-only catch block), `max-lines` 350 per file. `globalThis`, `self` and `window.{Math,Date,crypto,performance,navigator}` only in the effect homes; no `DOMParser`, `createContextualFragment`, `parseFromString`, `setHTMLUnsafe` or `parseHTMLUnsafe` in `ui/`; extensionless, barrel and dynamic imports rejected by the layer rules and the import-cycle test. Type assertions only as `as const`, except in the decoder kit and the DOM registry. TypeScript: `exactOptionalPropertyTypes` on, `noPropertyAccessFromIndexSignature` off. The full quality bar holds for all client, server, shared, adapter and script code and for non-e2e tests (`tests/{unit,server,content}/**`, 80 lines per function); `tests/e2e/**` joins after the D17 suite cut.
- **Rejected:** the verbatim port, also as a first pass before the refactor (the same end state, slower and costlier); a big-bang rewrite or a framework now, which would lose the step-by-step parity proof (D1).
- **Agreed:** David. Review: one consolidated code review after step 3.

## D19 Study state ownership

- **Chosen.** The controller drives commands, session preparation, and tab saves. Only it receives the capability to edit the live study model. The progress store owns durable records and settings, including merges from imports and other devices. The renderer draws prepared frames and can update stats without replacing an open card.
- **Why.** Rendering used to choose the next card and trigger persistence. That made DOM changes risky and left sync dependent on redraws. The separate interfaces let a contributor change card presentation without needing to trace storage and sync.
- **Scope.** This refactor keeps the current settings and progress formats and the current bank and protocol. It follows David's request for a maintainable base with browser parity.
