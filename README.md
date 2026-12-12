# Entrepreneurship exam study

Spaced-repetition study app for the TUM Entrepreneurship exam: past exam papers, generated and lecture questions with explanations, slide previews, progress tracking and sync across devices through a private resume link. Live at <https://entrepreneurship-exam-study.netlify.app/>.

## Run it locally

Requires Node 22 (`nvm use` reads `.nvmrc`).

```sh
npm ci
npx playwright install chromium   # once, for the browser tests
npm run dev                       # http://localhost:5173
```

`npm run dev` and `npm run preview` serve the app with a local, in-memory progress API, so nothing touches the production database.

## Check a change

```sh
npm run check
```

The [CI workflow](.github/workflows/ci.yml) and [PR check selection](scripts/check-scope.ts) show which checks run. Use focused local checks and let CI run Chromium.

ESLint loads `eslint.config.ts` through Node's built-in type stripping (`--flag unstable_native_nodejs_ts_config`, set in `npm run lint`); configure that flag in editor ESLint extensions if needed.

## Create a showcase account

```sh
npm run demo:account                 # a new seeded learner, uploaded to the live site
npm run demo:account -- --dry-run    # simulate only; nothing is uploaded
```

A seeded learner works through 12 days (`--days 7-30`) in a private local build: varying daily volume and accuracy, days off, reviews, parked cards, past papers and mock exams. From 08:00 Berlin time the plan includes this morning; earlier runs end yesterday. `--seed N` repeats a learner. Run on the MacBook or CI, not the VPS, because it drives Chromium.

Each live run creates a separate profile, verifies the saved progress and prints its resume link. Output goes to `.evidence/demo-account/`. Open the link in a private window: in your usual browser it switches that device to the demo profile.

## How it is built

- **Client:** TypeScript and plain DOM modules built by Vite (`src/client`).
- **Course content:** `content/courses/<course>/`, one folder per course: question bank, scenario variants, figures, slides, papers, slide previews.
- **Progress backend:** Netlify Function → private AWS Lambda → S3 (`src/server`, `netlify/`, `aws/`). See the [release runbook](docs/deployment.md).

[`docs/architecture.md`](docs/architecture.md) describes the layout and the contract that keeps saved progress valid, [`docs/decisions.md`](docs/decisions.md) why things are the way they are, and [`docs/findings.md`](docs/findings.md) known problems. Coding agents start at [`AGENTS.md`](AGENTS.md).

## Editing questions

Every change to `questions.json` is a new question-bank revision: open tabs ask to reload, and a question whose text changes starts over unless the release migrates its progress. See the contract in `docs/architecture.md` before editing. Slide previews are rendered from the lecture PDFs into `public/slide-previews/`:

```sh
npm run render:slide-previews -- \
  content/courses/tum-entrepreneurship/questions.json content/courses/tum-entrepreneurship/public
```
