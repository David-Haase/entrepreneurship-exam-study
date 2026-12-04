# Architecture

Exam-study web app for TUM Entrepreneurship, built so further courses can be added as content. Decisions and their reasons are in [decisions.md](decisions.md).

## Layout

```text
content/
  courses/tum-entrepreneurship/      one folder per course
    questions.json                   question bank; fingerprinted, see contract below
    scenario-variants.json           alternative wordings, served as /variants_patch.json
    course.json                      lecture names, papers, exam date
    public/                          served unchanged: assets/ slides/ papers/ slide-previews/
src/
  client/                            browser app, built by Vite
    index.html                       app markup
    main.ts                          composition root, CSS imports, virtual:course
    styles/                          CSS split by area, original cascade order
    core/                            pure logic, no DOM
    state/                           effect homes, storage, preferences, bank loader, store, sync, controller
    ui/                              screens (study/, progress/, parked, settings, devices, tour), layout, bootstrap
  shared/                            for client, server and scripts: zero-dependency decoders
                                     (decode.ts), course metadata type and decoder (course.ts), progress
                                     protocol constants, types and document decoder (progress.ts)
  server/progress/                   API handler, HTTP helpers, S3 + memory stores,
                                     proxy, Lambda transport, local API
netlify/functions/progress.mts       adapter: /api/progress -> proxy -> Lambda
aws/progress.ts                      adapter: Lambda event -> API handler -> S3
scripts/                             build-lambda.ts, render-slide-previews.ts, lib/, vite/, verify/
tests/
  content/                           node --test course/bank schema, fingerprint and asset tests
  e2e/                               Playwright characterization suite
  server/                            node --test server and bundle tests
  unit/                              node --test client core and state tests
docs/
```

## Runtime

```text
Browser ──static files──> Netlify CDN (dist/client)
Browser ──/api/progress──> Netlify Function
            checks the key; a write also needs the current progress version and,
            on the main bank, the current bank revision, else 410; derives the storage key
          ──Lambda invoke (credentials from Netlify Blobs, per deploy)──> Lambda
            validates, conditional write
          ──> S3  profiles/<sha256 of key>/<base64url bank id>.json
```

Locally, `npm run dev` and `npm run preview` serve the same content and mount the same API code with an in-memory store.

## Layer rules

Enforced by ESLint import restrictions:

- `core/` imports nothing from `state/` or `ui/` and does not touch the DOM.
- `state/` may import `core/`; it reaches the UI only through hooks passed in at startup.
- `ui/` may import `state/` and `core/`.
- `src/server/` never imports client code; `src/shared/` imports neither client nor server code.

Function and file limits (ESLint, D16, D18) for `src/client/**`, `src/server/**`, `src/shared/**`, `scripts/**`, `aws/**` and `netlify/**`: 50 lines per function, 350 lines per file, complexity 10, 25 statements, 4 parameters, nesting depth 3, 3 nested callbacks, and no empty or comment-only `catch` blocks. Tests under `tests/{unit,server,content}/**` enforce the same limits with 80 lines per function (`tests/e2e/**` stays outside them until the D17 suite cut). A stateful factory that outgrows them keeps its helpers at module scope, taking a small deps object, and only wires them (`createS3ProgressStore`, `createProgressProxy`, `courseContent`). Rules are never disabled inline.

## Contract

These are stable on purpose; changing one is a decision in `decisions.md` and a release step:

- **Bank fingerprint.** `activeBankRevision` is FNV-1a over the stable-stringified bank; question signatures hash `{ id, question }`. Any content change to the served bank is a new revision: open tabs must reload, and a changed question loses its progress unless the release migrates it. Until the clean-cut release (D15 phase C) the fingerprint also covers the `figureFallbacks: {}` the client adds and the bank's `preservedProgressSignatures`.
- **Storage names.** All `tum-entrepreneurship-*` keys in localStorage and sessionStorage, the S3 key layout and the key-derivation salt.
- **Protocol.** One current version (D15): reads always allowed for a valid key, writes need the current version and bank revision, otherwise 410 and the app reloads.
- **URLs.** `/`, `/questions.json`, `/variants_patch.json`, `/assets/*`, `/slides/*`, `/papers/*`, `/slide-previews/*`, `/api/progress`.

## Build output

- `dist/client/`: Netlify publish directory. Vite files under `static/` (immutable cache); content paths as listed above.
- `dist/lambda/` and `dist/lambda.zip`: the Lambda bundle (`aws/progress.handler`).
