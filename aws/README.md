# Study progress deployment

Netlify still handles `/api/progress` and existing resume links. It invokes the private AWS function `entrepreneurship-study-progress` in `eu-north-1`. The function receives the derived profile key used by the former Sites endpoint. It stores versioned JSON in S3, with conditional writes that reject stale revisions. Only its AWS execution role has bucket access.

Deploy `aws/progress.handler` with Node.js 22. Include `aws/progress.mjs`, `worker/index.js`, `netlify/functions/lib/progress-s3.mjs`, `package.json`, and the installed runtime dependencies. The function requires `ESHIP_S3_BUCKET`. Leave the Lambda function URL disabled.

The Netlify deployment requires `ESHIP_AWS_PROGRESS_FUNCTION` and `ESHIP_AWS_PROGRESS_REGION`. The selected deployment also needs an authenticated Netlify Blobs deploy store named `study-sync-private`, with the JSON entry `aws-lambda-invoke`. Its `accessKeyId` and `secretAccessKey` belong to an IAM identity restricted to invoking the one private Lambda. Attach the entry to the specific deployment ID before promoting it. A draft can verify cloud sync with a disposable resume key while the currently published deployment continues to serve users. A configured deploy without its credential fails closed. Keep credentials and progress snapshots out of Git and deployment artifacts.

The old Sites database can be read during cutover. Use the guarded export commands in `scripts/migrate-progress.mjs` to obtain and verify a frozen snapshot before changing the Netlify production deployment. Once the new deployment accepts writes, leave the old database frozen. Reconcile any newer S3 revisions before considering a rollback to the old database.
