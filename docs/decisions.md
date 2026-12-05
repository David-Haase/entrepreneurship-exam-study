# Architecture decisions

Record what was chosen, why, and who agreed. The [architecture map](architecture.md) describes the current code. The [v7 pull request](https://github.com/Loligplayer33/entrepreneurship-exam-study/pull/1) holds the refactor and rollout history.

## Client and progress service

David and the architecture review chose strict TypeScript, Vite and plain DOM modules. The app keeps state in the browser and uses one API, so server rendering would add complexity. Keeping domain rules independent of the UI lets a contributor replace individual screens.

Netlify can invoke the private Lambda, and the Lambda owns bucket access. S3 conditional writes protect concurrent saves. That stack meets the app's storage needs, and the same API runs with an in-memory store locally. The architecture review chose to document the existing resources because they rarely change and importing them into an infrastructure tool would add migration risk. [Adapter configuration](../aws/README.md).

## Course content

David and the architecture review chose one folder per course. Keep names, exam dates and hosted source paths out of the question bank so editing them leaves its revision intact. Separate scenario variants from the bank so wording edits can preserve progress. The hosted paths are part of the [release contract](architecture.md#contract).

David approved scoring S25-1, S25-16 and S25-19 using the official key. The v7 migration reset the earlier signatures for just those cards. S25-1 follows the official answer, Data, while the lecture also lists user-generated content as a derivative currency. [Migration test](../tests/server/migrate-progress-v7.test.ts).

## Build and packaging

Hashed build files use `/static/` because `/assets/` holds question figures. Immutable caching applies only to the hashed files. CSS minification stays off to preserve the font license and media queries that older Safari understands. The preview generator uses pinned PDF and WebP tooling for reproducible outputs. [Preview tests](../tests/content/slide-previews.test.ts).

AWS runs one ESM Lambda bundle. The build prefers ESM SDK modules and supplies `createRequire` for dependencies that need it. Netlify's packaging includes the pinned Lambda SDK so it runs the version the tests cover. [Lambda bundle test](../tests/server/lambda-bundle.test.ts) · [Netlify bundle test](../tests/server/netlify-bundle.test.ts).

## D15 One current release and progress format

David chose one live release and stored format so every tab follows the same rules. Writes require the current progress version and course release revision even for uploaded question sets. The proxy checks the browser's release and Lambda checks the invoking deployment's release before accessing storage. Stale writes return 410 and the app asks the learner to reload.

Stable keys, conditional writes and per-question signatures preserve progress across reloads. A format change uses a one-time migration with writers paused. The app reads the current bank format and offers the original file when an upload cannot be read. The offline converters still recover older uploads and progress exports. [Release and recovery steps](deployment.md) · [Lambda release checks](../tests/server/lambda-bundle.test.ts).

## Study state ownership

David chose one owner for each state change. The controller applies commands and prepares the frame. The progress store merges and saves records, including imports and sync updates. The renderer draws from prepared, read-only data. This lets layout work stay local to the screen and keeps saving independent of a redraw. [Controller tests](../tests/unit/study-controller.test.ts) · [Progress store tests](../tests/unit/progress-store.test.ts).

David requested a reversible pause for scheduled reviews. It is a preference shared by tabs in the same browser, like new question order. Study holds due cards and restores the mix of reviews and new cards on resume. New retries count cards available when they are queued. Pausing can bring an already queued retry forward. Due dates and the due count still reflect the saved review schedule.

## Dark mode

Felix chose a Theme setting with three values: match the device (the default), light or dark. David has not reviewed this change. The choice is a browser preference like question order, stored under `tum-entrepreneurship-theme-v1`, so it is never synced and needs no progress migration. It is the first new key since v7, so it is part of the release contract. The key is additive: the match-the-device choice stores nothing, a build without the setting ignores the key, and Start fresh clears it with the other app keys. Rolling back needs no data step.

Colors come from the variables in [`base.css`](../src/client/styles/base.css). `:root[data-theme="dark"]` overrides them, and the attribute is always `light` or `dark`. CSS cannot read the saved choice, so a script at the top of `index.html` sets the attribute before the first paint. The course plugin fills in its storage key from `storageKeys`, so the key has one definition. The script and `resolveTheme` in [`theme.ts`](../src/client/core/theme.ts) apply the same rule, an explicit choice before the device setting, and the end-to-end tests check both. The chart card on the Progress screen was already dark and keeps its colors.

A sun or moon button in the header changes the theme in one click, so the Settings control stays the place for the explicit three-way choice. The button flips the theme shown now. When the opposite is what the device already gives, it returns to the device setting instead of storing that value, so it never pins the theme by accident. Only a click makes that decision. A device change never rewrites a saved choice, so someone whose device switches by time of day can still keep one theme. This follows the Chrome web guidance and Lea Verou's two-state design. The rule is `toggledChoice` in [`theme.ts`](../src/client/core/theme.ts).

Slide previews and question figures keep their own colors, because inverting exam material would distort diagrams. The text and button colors in both themes meet 4.5:1 contrast, and an end-to-end test checks it on rendered elements. [Theme tests](../tests/unit/theme.test.ts) · [Theme end-to-end tests](../tests/e2e/theme.spec.ts).

## Production builds from main

David chose PRs for collaboration and automatic Netlify publication from `main`. The Netlify site holds the approved Lambda fingerprint and invoke credential. A production build copies the credential into its own deploy store only after matching the AWS bundle. This keeps credential access in Netlify and preserves the deploy-specific runtime setup. Use this site only for builds from trusted `main`.
