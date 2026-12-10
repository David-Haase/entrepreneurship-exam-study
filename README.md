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

Runs formatting, lint, type checks, Node tests, the production build and Playwright (desktop and phone). PR CI chooses checks from the [changed paths](scripts/check-scope.ts), with full coverage for unknown paths and pushes to `main`. Use focused local checks and let CI run Chromium. `npm run verify:mutations -- --list` lists individual browser regressions the mutation checker can replay.

ESLint loads `eslint.config.ts` through Node's built-in type stripping (`--flag unstable_native_nodejs_ts_config`, set in `npm run lint`); configure that flag in editor ESLint extensions if needed.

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
