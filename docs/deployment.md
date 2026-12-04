# Progress v7 release

Netlify serves the app and `/api/progress`. The function uses a deploy-specific credential to invoke `entrepreneurship-study-progress` in `eu-north-1`. The private Lambda runs `aws/progress.handler` on Node.js 22 and keeps progress under `profiles/` in its `ESHIP_S3_BUCKET`. See [the adapter configuration](../aws/README.md).

## Before the release

1. Get David's approval for the S25 explanations, the production maintenance window and the production changes. Schedule a short sync outage. Study continues locally during the pause. The v7 app must never read old progress and then write it back before the migration captures the legacy settings.
2. Record the currently published Netlify deploy ID, Lambda ARN, code SHA, runtime, handler, role, timeout, invocation qualifier and reserved concurrency. If production invokes `$LATEST`, use `aws lambda get-function` to download its current code ZIP to a private release directory. Verify the ZIP matches `CodeSha256`. A numbered version is also an immutable reference. Check which Lambda targets the live and previous Netlify deployments can invoke with their Blobs credentials. Identify any alias or numbered version that can still run the old code after cutover, and record how to restore its access if needed.
3. Confirm versioning is `Enabled` with `aws s3api get-bucket-versioning`. Verify the Lambda role has `s3:GetObject` and `s3:PutObject` on the bucket's `profiles/*`, and that Netlify's invoke identity has `lambda:InvokeFunction` on the selected Lambda ARN. Keep the migration operator separate. It needs `s3:ListBucket`, `s3:ListBucketVersions`, `s3:GetObject`, `s3:GetObjectVersion` and, for the approved apply or restore, `s3:PutObject`. Check the function has no public URL. Use the actual bucket, role and qualifier from the account.
4. Run `npm run check`, `npm run verify:mutations` and `npm run build:lambda`. Keep the `verify-app` proof. Stage the Netlify deploy with auto publishing locked. Attach `study-sync-private/aws-lambda-invoke` to that deploy ID. Check `/`, its hashed asset, `/questions.json` and the unauthenticated 401 from `/api/progress`. Send a GET to `/api/progress?bank=<course-id>` with a disposable bearer key and expect 200 with revision 0. This verifies the deploy credential can invoke Lambda and read from S3. The preview targets the production bucket, so keep its checks read-only. [Netlify deploy management](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/) · [Deploy-specific Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)

## Rehearse on private copies

From an authenticated read-only shell, set `ESHIP_RELEASE_BUCKET` to the verified bucket name. Use a private directory outside the checkout. The `profiles/` part of each path identifies the standard and custom banks to the migration.

```sh
umask 077
ESHIP_RELEASE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/eship-release.XXXXXX")
aws s3 cp "s3://${ESHIP_RELEASE_BUCKET}/profiles/" "$ESHIP_RELEASE_DIR/before/profiles/" --recursive
node scripts/migrate-progress-v7.ts --source-dir "$ESHIP_RELEASE_DIR/before"
node scripts/migrate-progress-v7.ts --source-dir "$ESHIP_RELEASE_DIR/before" --out-dir "$ESHIP_RELEASE_DIR/after" --apply
node scripts/migrate-progress-v7.ts --source-dir "$ESHIP_RELEASE_DIR/after"
```

Check that every expected object was scanned, no object is corrupt, and the second dry run reports zero changes. Inspect unexpected drops before scheduling release. Seven old signatures map to current cards. S25-1, S25-16 and S25-19 reset by design. The migration keeps matching cards and preserves the question signatures of custom banks. Keep snapshots, object keys and deploy credentials out of Git and shared logs.

A v6 `study-progress.json` download needs one offline conversion to preserve its review and sample settings. Import the new file from Devices. The conversion leaves the original in place and requires no AWS access.

```sh
node scripts/migrate-progress-v7.ts --backup path/to/study-progress.json --out-file path/to/study-progress-v7.json
```

## Approved cutover

1. Set the shared Lambda's reserved concurrency to `0` with `aws lambda put-function-concurrency`. Pause any other Lambda identified in preflight that can still write to the same bucket. Wait at least the longest configured timeout for requests already in flight to drain. Confirm that progress invocations are throttled before taking the snapshot. Keep the current Netlify deploy live until the replacement is ready. [Lambda concurrency](https://docs.aws.amazon.com/lambda/latest/dg/configuration-concurrency.html)
2. Capture the latest `VersionId` of every `profiles/` object with `aws s3api list-object-versions`. Take a fresh backup of those versions and repeat the dry run while sync is paused. Retain the manifest and original concurrency setting for rollback.
3. Upload the built `dist/lambda.zip` and wait for `aws lambda wait function-updated`. If using an alias, publish the new version and verify that the alias targets it. Keep concurrency at `0`. The new Lambda accepts PUT only from the current Netlify transport. Before reopening sync, ensure any older deploy still invoking a numbered v6 version or a separate function loses invoke access to that target. The version check only protects requests that reach the new Lambda code.
4. Run the S3 migration. The dry run must complete first. `--apply` writes conditionally against the ETag read by the script.

   ```sh
   node scripts/migrate-progress-v7.ts --bucket "$ESHIP_RELEASE_BUCKET" --region eu-north-1
   node scripts/migrate-progress-v7.ts --bucket "$ESHIP_RELEASE_BUCKET" --region eu-north-1 --apply
   node scripts/migrate-progress-v7.ts --bucket "$ESHIP_RELEASE_BUCKET" --region eu-north-1
   ```

   Keep sync paused until the count matches the frozen inventory and the final dry run reports zero changes, conflicts and corrupt objects. The command exits nonzero if it reports an unresolved conflict or corrupt object. On interruption, inspect the manifest and the dry-run outcome before resuming the migration.

5. Publish the staged Netlify deploy by its ID. Confirm the production URL serves its expected assets and bank revision. Restore the original Lambda concurrency setting. If there was no reserved concurrency, use `aws lambda delete-function-concurrency`.
6. With an approved disposable profile, save an answer and open the resume link in a fresh browser context. Check the answer and preference carry over. Verify an old PUT gets a 410 and the old tab can reload into the current app. Watch Lambda errors and sync responses, then restore Netlify's previous auto-publishing setting.

## Rollback

If the cutover fails before reopening sync, keep concurrency at `0`. Restore the old Lambda alias target or upload the verified previous code ZIP. For each changed progress object, read the saved `VersionId` with `aws s3api get-object --version-id` and write those bytes back as a new version with `aws s3api put-object --if-match` against the current ETag. Pause if a conditional restore fails. Verify the restored objects against the frozen manifest, publish the previous Netlify deploy by ID, then restore the original concurrency setting and check sync.

If v7 has already accepted writes, pause sync and preserve the current object versions before any restore. Reconcile post-cutover activity with the previous format before restoring data, or fix the deployed v7 version and keep those writes. Republishing Netlify alone cannot roll back S3 or Lambda.
