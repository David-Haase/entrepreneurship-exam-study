# Study progress deployment

Netlify still handles `/api/progress` and existing resume links. It invokes the private AWS function `entrepreneurship-study-progress` in `eu-north-1`. The function receives the derived profile key used by the former Sites endpoint. It stores versioned JSON in S3, with conditional writes that reject stale revisions. Only its AWS execution role has bucket access.

## Lambda

Run `npm run build:lambda`, which needs `zip`, and upload `dist/lambda.zip` as the function code. The archive holds the single bundle `aws/progress.mjs`, AWS SDK included, so it needs no `node_modules`. Use the Node.js 22 runtime with the handler `aws/progress.handler`. Set `ESHIP_S3_BUCKET`; without it every progress read and save returns 503 `progress_unavailable`. Leave the Lambda function URL disabled.

## Netlify

The Netlify deployment requires `ESHIP_AWS_PROGRESS_FUNCTION` and `ESHIP_AWS_PROGRESS_REGION`; if either is missing, every sync returns 503 `progress_unavailable`. The selected deployment also needs an authenticated Netlify Blobs deploy store named `study-sync-private`, with the JSON entry `aws-lambda-invoke`. Its `accessKeyId` and `secretAccessKey` belong to an IAM identity restricted to invoking the one private Lambda. Attach the entry to the specific deployment ID before promoting it. A draft can verify cloud sync with a disposable resume key while the currently published deployment continues to serve users. A configured deploy without its credential fails closed. Keep credentials and progress snapshots out of Git and deployment artifacts.

`netlify.toml` adds the pinned `@aws-sdk/client-lambda` to the function archive, which Netlify would otherwise leave to the Lambda runtime. `tests/server/netlify-bundle.test.ts` bundles the function as Netlify does and checks that it invokes the Lambda.

## Old Sites database

The migration script `scripts/migrate-progress.mjs` no longer exists; its last version is in commit `b773c7e`. Leave the old database frozen, and reconcile any newer S3 revisions before considering a rollback to it.
