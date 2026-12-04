# Progress v7 release

Netlify serves the app and `/api/progress`. The function uses a deploy-specific credential to invoke `entrepreneurship-study-progress` in `eu-north-1`. The private Lambda runs `aws/progress.handler` on Node.js 22 and keeps progress under `profiles/` in its `ESHIP_S3_BUCKET`. See [the adapter configuration](../aws/README.md).

## Before the release

1. Get David's approval for the S25 explanations, the production maintenance window and the production changes. Schedule a short sync outage. Study continues locally during the pause. The v7 app must never read old progress and then write it back before the migration captures the legacy settings.
2. Record the currently published Netlify deploy ID, Lambda ARN, code SHA, runtime, handler, role, timeout, invocation qualifier and reserved concurrency. If production invokes `$LATEST`, use `aws lambda get-function` to download its current code ZIP to a private release directory. Verify the ZIP matches `CodeSha256`. A numbered version is also an immutable reference. Check which Lambda targets the live and previous Netlify deployments can invoke with their Blobs credentials. Identify any alias or numbered version that can still run the old code after cutover, and record how to restore its access if needed.
3. Confirm versioning is `Enabled` with `aws s3api get-bucket-versioning`. Verify the Lambda role has `s3:GetObject` and `s3:PutObject` on `profiles/*` and `s3:ListBucket` on the bucket. A fresh profile read must receive a missing-object result, which S3 can report as 403 without bucket listing permission. Verify Netlify's invoke identity has `lambda:InvokeFunction` on the selected Lambda ARN and the function has no public URL. The separate migration operator needs `s3:ListBucket`, `s3:ListBucketVersions`, `s3:GetObject`, `s3:GetObjectVersion` and, for the approved apply or restore, `s3:PutObject`. [S3 GetObject permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)
4. Run `npm run check`, `npm run verify:mutations` and `npm run build:lambda` from the exact candidate. Keep the `verify-app` proof. Check whether Netlify is linked to Git before merging. If a merge can trigger a published deployment, lock auto publishing first. Stage a draft and record its ID. Check `/`, its hashed asset, `/questions.json` and the unauthenticated 401 from `/api/progress`. Keep the draft disconnected from production progress during this check. [Netlify deploy management](https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/)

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

Check that every expected object was scanned, no object is corrupt, and the second dry run reports zero changes. Seven old signatures map to current cards. The three old course signatures for S25-1, S25-16 and S25-19 reset. The migration retains other valid records, including uploads that share the course ID. Keep snapshots, object keys and deploy credentials out of Git and shared logs.

A v6 `study-progress.json` download needs one offline conversion to preserve its review and sample settings. Import the new file from Devices. The conversion leaves the original in place and requires no AWS access.

```sh
node scripts/migrate-progress-v7.ts --backup path/to/study-progress.json --out-file path/to/study-progress-v7.json
```

## Recover a previously uploaded question bank

On v6, use Settings → Question bank → Download questions.json. After the switch, an unreadable saved upload opens Settings with **Download saved bank**. This saves the original text. Progress stays paused until a valid bank is imported or the default is restored.

Run the converter offline from the checkout, then use **Import JSON bank** in the same browser and profile.

```sh
node scripts/migrate-custom-bank-v7.ts saved-questions.json converted-questions.json
```

The converter writes a new file and reports retired bank metadata. The bank ID and optional revision field stay the same. Matching question records reopen in the existing profile with their saved review settings. The current app uses the course metadata and hosted source files. A file with an incompatible question or bank ID stops with a validation message and leaves the original intact.

An upload may contain retired question fields such as `lectureTitle`, `disputed` or `disputeNote`. Before the switch, open that upload and also use Settings → Progress and devices → Download progress. Convert both files together, then import the converted bank followed by the converted progress.

```sh
node scripts/migrate-custom-bank-v7.ts saved-questions.json converted-questions.json \
  --progress-backup study-progress.json --out-progress converted-progress.json
```

Disputed questions remain ungraded and any note they displayed stays in the explanation. The other retired question metadata was unused. The converter updates progress records with an exact match to the previous question signature.

After the switch, a browser with no v6 export can use its existing local profile. Before importing or restoring a bank, use **Download saved bank**. Run this command from the checkout to find the stored profile's key suffix.

```sh
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { encodeStorageId } from "./src/client/core/fingerprint.ts";
  const { id } = JSON.parse(readFileSync(process.argv[1], "utf8"));
  console.log(encodeStorageId(id));
' saved-questions.json
```

In Developer Tools → Application or Storage → Local Storage for the study site, find the entry that begins with `tum-entrepreneurship-study-profile-v2/` and ends with that suffix. If multiple profiles match, use the one whose middle component equals the value at `tum-entrepreneurship-device-sync-v1`. Copy the profile value into a private `stored-progress.json` file. The keys contain the private resume credential. Use `--progress-backup stored-progress.json` in the conversion command. The converter verifies the saved bank revision before producing a progress file.

If no matching backup or browser profile is available, `--bank-only` converts the bank, and only records for unchanged questions match automatically. Retain the original files until the recovered bank and progress open.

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

5. Restore the new Lambda's concurrency to the original setting after verifying the write gate and blocking every old target that could still write. If there was no reserved concurrency, use `aws lambda delete-function-concurrency`. Attach `study-sync-private/aws-lambda-invoke` to the staged deploy ID. With an approved disposable profile on the draft, confirm an authenticated GET returns HTTP 200 and revision 0. Save an answer, change a preference and open the resume link in a fresh browser context. Confirm both changes carry over. This checks the actual candidate function's read, create and update permissions before publishing. Pause sync again if a check fails. [Deploy-specific Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)
6. Publish the staged deploy by its ID and confirm the public URL serves its assets and bank revision. Reopen the disposable profile from the public URL and confirm the saved answer and preference. Verify an old write is refused and an old tab can reload into the current app. Watch Lambda errors and sync responses, then restore Netlify's previous auto-publishing setting if it was changed.

## Rollback

If the cutover fails before v7 accepts learner writes, pause all writers again. The disposable profile used for the staged check can be left alone. Restore the old Lambda alias target or upload the verified previous code ZIP. For each changed progress object, read the saved `VersionId` with `aws s3api get-object --version-id` and write those bytes back as a new version with `aws s3api put-object --if-match` against the current ETag. Pause if a conditional restore fails. Verify the restored objects against the frozen manifest. Restore the previous deployment's invoke permissions if they were revoked. Publish the previous Netlify deploy by ID, restore the original concurrency setting, and verify an authenticated GET before resuming study traffic.

If v7 has accepted learner writes, pause sync and preserve the current object versions before any restore. Reconcile post-cutover activity with the previous format before restoring data, or fix the deployed v7 version and keep those writes. Republishing Netlify alone cannot roll back S3 or Lambda.
