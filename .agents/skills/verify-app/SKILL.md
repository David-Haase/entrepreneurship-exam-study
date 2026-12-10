---
name: verify-app
description: Prove a user journey or browser regression the existing CI does not establish, using an isolated exam-study build.
---

# Verify the app

Start from the closest [Playwright spec](features/README.md). Use the passing CI run for the candidate if it already proves the behavior. For AWS, Netlify or S3 proof, use the [release runbook](../../../docs/deployment.md).

Run browser work on CI or the approved MacBook. For a one-off drive, create `.evidence/<run-id>/<name>.spec.ts` and import `test`, `expect` and the needed helpers from [the suite fixture](../../../tests/e2e/fixtures.ts). Use learner controls for setup and assertion. Match the proof to the claim: visible result or focus, a screenshot for layout, or a request and stored record for sync.

```sh
node scripts/verify/serve.ts start --port 4180
node scripts/verify/drive.ts .evidence/<run-id>/<name>.spec.ts --port 4180 --project=desktop
node scripts/verify/serve.ts stop --port 4180
```

Choose another port if busy. Use a fresh browser context for each learner and restart the preview when a claim needs an empty server. Keep the drive and the artifact that proves the result. To check whether a test catches one known regression, list mutation cases with `npm run verify:mutations -- --list` and replay that case with `--case`.
