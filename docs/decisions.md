# Architecture decisions

Record what was chosen, why, and who agreed. Use the [architecture map](architecture.md) for the current layout and the [release runbook](deployment.md) for operational steps. The [v7 pull request](https://github.com/Loligplayer33/entrepreneurship-exam-study/pull/1) and Git history hold the refactor plan and release timeline.

## D1 Frontend stack

David and the architecture review chose strict TypeScript, Vite and plain DOM modules. Types make the interfaces between modules and the progress format explicit. The app keeps state in the browser and uses one API, so server rendering would add complexity. Keeping the core framework-free leaves room to replace individual screens.

## D2 Backend

David and the architecture review kept Netlify → private Lambda → S3. The Lambda owns bucket access. Netlify has invoke-only access, and S3 conditional writes protect against concurrent saves. A shared TypeScript API runs with an in-memory store for local development and tests. The existing stack already meets the app's storage needs.

## D3 Infrastructure

The architecture review chose to document the existing resources in the [adapter notes](../aws/README.md) and [runbook](deployment.md). The resources rarely change. Importing them into an infrastructure-as-code tool would add migration risk and maintenance for the current setup.

## D4 Sites removal

David approved retiring the ChatGPT Sites and Cloudflare Worker/D1 path after migration. Netlify is the single public origin. The old fallback and browser handoff were removed with the retired service.

## D5 Course layout

David and the architecture review chose one folder per course. Keep names, exam dates and hosted source paths in `course.json` so metadata edits leave the question bank revision alone. The bank contains questions and the separate scenario file holds alternative wording. That split lets a scenario edit preserve saved progress. The public `/variants_patch.json` name remains part of the URL contract. [Content tests](../tests/content/bank.test.ts).

## D6 Compatibility contract (superseded)

David and the architecture review initially kept the old protocols during the rewrite to prove parity. D15 replaced that release policy. The [architecture contract](architecture.md#contract) still defines the stable URLs, storage names and bank fingerprint.

## D7 Client layers

The architecture review chose pure domain code in `core/`, browser state and effects in `state/`, and rendering in `ui/`. Import rules let UI call state and core. State reaches UI through hooks supplied at startup. Keeping server and shared code independent of the client keeps the progress API runnable on its own.

## D8 Build output

Generated files use `/static/` because `/assets/` already contains question figures. Only the hashed `/static/*` files get immutable caching. CSS minification stays off to preserve the font license and media queries that older Safari understands. JavaScript is minified.

## D9 TypeScript conventions

Use the pinned TypeScript and Node versions in the repository. Strict settings and explicit `.ts` imports let Node run the test and script files directly. The preview renderer uses pinned PDFium and WebP encoders to reproduce the committed slide images. Changing either encoder or renderer requires checking the generated output. [Preview tests](../tests/content/slide-previews.test.ts).

## D10 Lambda packaging

The bundle review chose one ESM Lambda bundle under `dist/lambda/` with the handler `aws/progress.handler`. The build prefers ESM SDK modules and supplies `createRequire` for dependencies that need it. Netlify's function packaging ships the pinned Lambda SDK so it uses the version covered by the tests. [Lambda bundle test](../tests/server/lambda-bundle.test.ts) · [Netlify bundle test](../tests/server/netlify-bundle.test.ts).

## D11 Baseline verification (completed)

The original app at `b773c7e` provided the frozen reference during the rewrite. Matching browser runs made intentional differences reviewable. D17 governs ongoing verification.

## D12 Deliberate behavior changes

The rewrite removed standalone file mode and the fallback to Sites. Missing Lambda settings now report an unavailable sync service. Invalid storage IDs fail at input validation, and unreadable browser progress stays on disk until the learner decides how to recover it. The v7 protocol change is recorded in D15. [API tests](../tests/server/api.test.ts) · [Browser recovery tests](../tests/e2e/protocol-tabs.spec.ts).

## D13 Question order setting

David chose to remember “New question order” as a browser preference so opening a new tab or reloading keeps the learner's choice. [Browser test](../tests/e2e/settings-data.spec.ts).

## D14 Scoring former disputed questions

David approved scoring S25-1, S25-16 and S25-19 using the official answer key and the revised explanations. The scored exam follows its key. The v7 migration reset the earlier signatures for those three questions. S25-1's explanation follows the key's answer, Data, while the lecture also lists user-generated content as a derivative currency. [Migration tests](../tests/server/migrate-progress-v7.test.ts).

## D15 One current release and progress format

David chose one live release and stored format so every tab follows the same rules. Reads require a valid key. A write requires the current progress version and course release revision even for an uploaded question set. The proxy checks the browser's release and Lambda checks the invoking deployment's release. A stale write returns 410 and the app asks the learner to reload.

Stable keys, conditional writes and per-question signatures preserve progress across reloads. A format change uses a one-time migration with writers paused. The v7 converter remaps seven known aliases and removes the three exact signatures retired by D14. It keeps other valid records, including records from uploads that share the course ID. Unsynced changes on the seven aliased cards made in a tab left open across that release could be lost.

The app reads the current bank format. Settings offers the original file when an upload cannot be read. The offline converters still recover older uploads and progress exports. [Recovery steps](deployment.md#recover-a-v6-progress-backup) · [Lambda release checks](../tests/server/lambda-bundle.test.ts).

## D16 Verification workflow

David chose proof in the running app as part of finishing a change. Drive the normal user path and check visible results and durable side effects. Put recurring operations in scripts and recurring mistakes behind types, lint rules or tests. [Agent guide](../AGENTS.md) · [Verify the app](../.devin/skills/verify-app/SKILL.md).

## D17 Verification layout

`npm run check` is the local and CI gate. Put each behavior check at the lowest layer that can observe the regression. Unit tests cover domain rules, content tests cover the bank and assets, server tests cover the API and deploy bundles, and browser tests cover learner journeys. Run the mutation check when tests or a mutation target change. Each deliberate break must fail an assertion in its designated test against the same inventory as the passing control.

The browser suite accepts only a loopback address because its journeys write progress. Production-connected smoke checks use an approved disposable profile under the [release runbook](deployment.md).

## D18 Refactor around ownership

David chose a refactor that addressed the shared mutable state and mixed responsibilities of the original script. Each module has a defined owner, boundary decoders and typed outcomes. The review used the existing user journeys to preserve behavior as the client was split. The [architecture map](architecture.md#layer-rules) and lint configuration describe the enforced rules for future changes.

## D19 Study state ownership

David approved giving the controller the sole edit capability for the live study session. It applies commands and prepares the frame. The progress store merges and saves records, including imports and sync updates. The renderer draws from prepared, read-only data. This lets layout work stay local to the screen and keeps saving independent of a redraw. [Controller tests](../tests/unit/study-controller.test.ts) · [Progress store tests](../tests/unit/progress-store.test.ts).
