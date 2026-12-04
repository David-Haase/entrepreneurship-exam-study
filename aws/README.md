# Study progress deployment

See the [release runbook](../docs/deployment.md) for staging, migration and rollback.

Netlify serves `/api/progress` and invokes the private AWS function `entrepreneurship-study-progress` in `eu-north-1` with a profile key derived from the device key. It stores versioned JSON in S3, with conditional writes that reject stale revisions. Only its AWS execution role has bucket access.

## Lambda

Run `npm run build:lambda`, which needs `zip`, and upload `dist/lambda.zip` as the function code. The archive holds the single bundle `aws/progress.mjs`, AWS SDK included, so it needs no `node_modules`. Use the Node.js 22 runtime with the handler `aws/progress.handler`. Set `ESHIP_S3_BUCKET`; without it every progress read and save returns 503 `progress_unavailable`. Leave the Lambda function URL disabled.

## Netlify

The Netlify deployment requires `ESHIP_AWS_PROGRESS_FUNCTION` and `ESHIP_AWS_PROGRESS_REGION`. If either is missing, every sync returns 503 `progress_unavailable`. The selected deployment also needs an authenticated Netlify Blobs deploy store named `study-sync-private`, with the JSON entry `aws-lambda-invoke`. Its `accessKeyId` and `secretAccessKey` belong to an IAM identity restricted to invoking the one private Lambda. During the approved cutover, attach the entry to the staged deploy ID and verify sync using a disposable profile before promoting it. Keep credentials and progress snapshots out of Git and deployment artifacts. [Cutover steps](../docs/deployment.md#approved-cutover).

`netlify.toml` adds the pinned `@aws-sdk/client-lambda` to the function archive, which Netlify would otherwise leave to the Lambda runtime. `tests/server/netlify-bundle.test.ts` bundles the function as Netlify does and checks that it invokes the Lambda.
