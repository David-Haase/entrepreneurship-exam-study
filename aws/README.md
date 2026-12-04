# Study progress deployment

See the [release runbook](../docs/deployment.md) for staging, migration and rollback.

Netlify serves `/api/progress` and invokes the private AWS function `entrepreneurship-study-progress` in `eu-north-1` with a profile key derived from the device key. It stores versioned JSON in S3, with conditional writes that reject stale revisions. Only its AWS execution role has bucket access.

## Lambda

Run `npm run build:lambda`, which needs `zip`, and upload `dist/lambda.zip` as the function code. The archive holds the single bundle `aws/progress.mjs`, AWS SDK included, so it needs no `node_modules`. Use the Node.js 22 runtime with the handler `aws/progress.handler`. Set `ESHIP_S3_BUCKET`; without it every progress read and save returns 503 `progress_unavailable`. Leave the Lambda function URL disabled.

## Netlify

The Netlify build and function use `ESHIP_AWS_PROGRESS_FUNCTION` and `ESHIP_AWS_PROGRESS_REGION`. Each running deploy reads `aws-lambda-invoke` from its own `study-sync-private` Blobs store. The credential belongs to an IAM identity restricted to invoking this Lambda.

The site's `study-sync-release` Blobs store holds one `approved-release` entry owned by the release operator. Its JSON has `lambdaBundleSha256` for `aws/progress.mjs` in the verified Lambda ZIP and `credentials` for the invoke-only identity. The production build compares the fingerprint and copies the credential into the new deploy before it probes Lambda. Keep PR and branch builds off this site because build plugins can read its stores. For an approved manual draft, attach the credential to that deploy and verify a disposable profile before publishing. [Release steps](../docs/deployment.md).

Changes to `aws/progress.ts`, the shared progress API or S3 storage require the coordinated AWS rollout. A merge releases the Netlify build. The release operator builds and updates Lambda separately and keeps access to profile data and backups in AWS. Keep credentials, account access and progress snapshots out of Git.

`netlify.toml` adds the pinned `@aws-sdk/client-lambda` to the function archive, which Netlify would otherwise leave to the Lambda runtime. `tests/server/netlify-bundle.test.ts` bundles the function as Netlify does and checks that it invokes the Lambda.
