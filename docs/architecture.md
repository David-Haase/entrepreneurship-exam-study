# Architecture

Exam-study web app for TUM Entrepreneurship, built so further courses can be added as content. Decisions and their reasons are in [decisions.md](decisions.md).

Markers: **[exists]** on the branch now, **[next]** being built, **[planned]** later in the restructure.

## Layout

```text
content/
  courses/tum-entrepreneurship/      [exists] one folder per course
    questions.json                   question bank; fingerprinted, see contract below
    scenario-variants.json           alternative wordings, served as /variants_patch.json
    course.json                      [planned] lecture names, papers, exam date
    public/                          served unchanged: assets/ slides/ papers/ slide-previews/
  schemas/                           JSON schemas for content files
src/
  client/                            browser app, built by Vite
    index.html                       [exists] markup, moved verbatim from app.html
    main.js                          [exists] original script, moved verbatim; replaced by the modules below
    styles/                          [exists] CSS split by area, original cascade order
    core/                            [next] pure logic, no DOM
    state/                           [next] storage, sync client, app context
    ui/                              [next] one module per screen
  shared/                            [exists] for client, server and scripts: progress protocol constants and
                                     types (progress.ts, incl. the current bank's id and revision), course
                                     metadata type, JSON guards
  server/progress/                   [exists] API handler, HTTP helpers, S3 + memory stores,
                                     proxy, Lambda transport, local API
netlify/functions/progress.mts       [exists] adapter: /api/progress -> proxy -> Lambda
aws/progress.ts                      [exists] adapter: Lambda event -> API handler -> S3
scripts/                             build-lambda.ts, render-slide-previews.ts, lib/, vite/, verify/
tests/
  e2e/                               [exists] Playwright characterization suite
  server/                            [exists] node --test server tests
  unit/                              [exists] node --test client core tests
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

Locally, `npm run dev` and `npm run preview` serve the same content and mount the same API code with an in-memory store **[next]**.

## Layer rules

Enforced by ESLint import restrictions:

- `core/` imports nothing from `state/` or `ui/` and does not touch the DOM.
- `state/` may import `core/`; it reaches the UI only through hooks passed in at startup.
- `ui/` may import `state/` and `core/`.
- `src/server/` never imports client code; `src/shared/` imports neither client nor server code.

Function limits (ESLint, D16) for `src/server/`, `src/shared/`, `src/client/core/`, `aws/`, `netlify/` and `scripts/`: 50 lines, complexity 10, 25 statements, 4 parameters, nesting depth 3, 3 nested callbacks; tests (except `tests/e2e/` for now) 80 lines per function. A stateful factory that outgrows them keeps its helpers at module scope, taking a small deps object, and only wires them (`createS3ProgressStore`, `createProgressProxy`, `courseContent`). Rules are never disabled inline.

## Contract

These are stable on purpose; changing one is a decision in `decisions.md` and a release step:

- **Bank fingerprint.** `activeBankRevision` is FNV-1a over the stable-stringified bank; question signatures hash `{ id, question }`. Any content change to the served bank is a new revision: open tabs must reload, and a changed question loses its progress unless the release migrates it. Until the clean-cut release (D15 phase C) the fingerprint also covers the `figureFallbacks: {}` the client adds and the bank's `preservedProgressSignatures`.
- **Storage names.** All `tum-entrepreneurship-*` keys in localStorage and sessionStorage, the S3 key layout and the key-derivation salt.
- **Protocol.** One current version (D15): reads always allowed for a valid key, writes need the current version and bank revision, otherwise 410 and the app reloads.
- **URLs.** `/`, `/questions.json`, `/variants_patch.json`, `/assets/*`, `/slides/*`, `/papers/*`, `/slide-previews/*`, `/api/progress`.

## Build output

- `dist/client/`: Netlify publish directory. Vite files under `static/` (immutable cache); content paths as listed above.
- `dist/lambda/` and `dist/lambda.zip`: the Lambda bundle (`aws/progress.handler`).
