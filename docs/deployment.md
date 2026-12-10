# Release runbook

Netlify serves the app and forwards progress requests to a private AWS Lambda. The Lambda stores progress in versioned S3 objects under `profiles/`. See the [adapter configuration](../aws/README.md).

## Routine releases from main

GitHub requires a PR and the `check` job. Every merge into `main` triggers the production Netlify build. The build checks that its Lambda bundle matches the AWS rollout approved by the release operator. It gives the candidate its own invoke credential, then checks a progress read and a write-shaped request that stops before saving. A failed check blocks publication. Verify the published Netlify deploy serves the merged commit and the live progress read works. Retain the previous verified Netlify deploy ID as the rollback point. Routine releases leave Lambda and saved profiles in place.

The production site builds `main` only. It receives GitHub push events, and branch deploys and PR previews stay off. Use the private local preview for feature testing. To roll back a Netlify-only release, lock publishing, restore the last verified deploy and verify sync. Fix or revert through a PR before unlocking.

When enabling the connection on a site, hold the verified live deploy in place. Check for untrusted branch or PR deploys and queued builds before adding the site-wide release entry. Verify the first Git-triggered candidate on its draft URL before enabling automatic publishing.

## Before a coordinated cutover

Use the steps below when the question-bank revision, progress contract or Lambda artifact changes. Coordinate with the release operator before merging so automatic publishing cannot get ahead of AWS or a data migration. When release inputs may have changed, the PR check compares the actual bank revision, protocol and built Lambda digest in its summary. The same read-only comparison is available with `node scripts/compare-release.ts <base> [candidate]`. Inspect changes to Netlify routing or deployment configuration separately. Decide whether existing profiles need conversion and what a rollback would require after new-format writes.

1. Get David's approval for production changes. For a release that requires a sync pause, agree on the window and tell David when sync stops and resumes. Coordinate changes to the protocol version or course release revision across the browser, Netlify function and Lambda. Use the data migration steps only when saved progress needs conversion.
2. Use the passing GitHub `check` for the release tree. Add focused [browser proof](../.agents/skills/verify-app/SKILL.md) when the changed behavior needs it and verify the actual Netlify candidate during cutover. Build the Lambda with `npm run build:lambda` when its code or release stamp changes. Confirm the operator can finish and roll back before locking auto-publishing or pausing sync.
3. Stage an unpublished Netlify draft and record its ID. Check that it serves the expected HTML, hashed assets and bank revision. Expect 401 from `/api/progress` without a key. Confirm the draft's **Functions** environment resolves `ESHIP_AWS_PROGRESS_FUNCTION` and `ESHIP_AWS_PROGRESS_REGION` in its deploy context. With the deploy-specific credential still detached, send a read-only request with a disposable key. Check that the function log reports the missing credential, which confirms the runtime found both settings. A working static preview alone cannot verify the function environment.
4. Record the published Netlify deploy ID and the Lambda target, code digest, runtime, handler, role, timeout and reserved concurrency. Identify any other function, alias or numbered version that can still write the same bucket and how to stop it. For rollback, keep an immutable Lambda version or download the current `$LATEST` code with `aws lambda get-function` and match its ZIP hash to `CodeSha256`. Keep that ZIP in a private, versioned, encrypted S3 release object outside `profiles/`. Record its exact bucket, key and version privately. Validate the reference with `aws lambda update-function-code --dry-run` using `--s3-bucket`, `--s3-key` and `--s3-object-version`.
5. Check that S3 versioning is `Enabled`. The Lambda role needs `s3:GetObject` and `s3:PutObject` on `profiles/*` and `s3:ListBucket` on the bucket. Without listing permission, a missing profile can return 403 instead of 404. Netlify's identity needs `lambda:InvokeFunction` on the selected private Lambda. An operator performing a migration or rollback also needs to list and read specific object versions and write conditionally. [S3 permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)

## Rehearse a progress migration

Use the profile snapshot and recovery manifest when the release will rewrite saved progress. For compatible releases that leave existing profiles intact, keep the previous Netlify deploy and the verified Lambda rollback artifact. Preserve the plan for reconciling new-format writes if a later rollback would need it.

Copy `profiles/` to a private directory outside the checkout with `umask 077`. Preserve the object paths, run the release's dry run, apply to a second local copy, and rerun it against the result. Check that the counts match the inventory, all data loss matches the approved changes, and the final dry run reports zero changes, conflicts or corrupt objects. Keep profile keys, snapshots and credentials out of Git and shared logs.

The v7 converter takes `--source-dir` pointing at the snapshot or its `profiles/` folder. Add `--out-dir` and `--apply` to write the converted copy. Its cloud mode is `node scripts/migrate-progress-v7.ts --bucket "$ESHIP_RELEASE_BUCKET" --region eu-north-1`. Cloud mode is read-only unless you pass `--apply`.

## Approved cutover

1. For a migration, set reserved concurrency to `0` with `aws lambda put-function-concurrency` and pause any other identified writer. Wait at least the longest configured timeout for in-flight requests to drain. Confirm that AWS throttles a direct invocation using the current deploy's invoke identity.
2. For a migration, capture the latest `VersionId` of each progress object with `aws s3api list-object-versions`. Back up those exact versions, verify the copies, and repeat the dry run while sync is paused. Retain the manifest and original concurrency setting for rollback.
3. If the Lambda changes, upload the candidate ZIP and wait for `aws lambda wait function-updated`. Verify its code digest and any alias target. Update the approved Netlify release entry with the SHA-256 of `aws/progress.mjs` extracted from that verified ZIP. Before reopening sync, block previous deploys from invoking any old target still able to write. The release check only protects requests that reach the current Lambda.
4. If saved data needs conversion, apply the rehearsed migration conditionally against the ETags it read. Rerun its dry run and check for zero changes, conflicts or corrupt objects across the frozen inventory before inviting writes. On interruption, inspect the manifest and dry-run result before resuming.
5. Attach the invoke credential to the staged deploy's `study-sync-private` Blobs store under `aws-lambda-invoke`. Restore the original Lambda concurrency if it was paused. Use an approved disposable profile on the draft. An authenticated GET should return HTTP 200 and revision 0. Save an answer, update a preference and open the resume link in a fresh browser context. Verify both changes reached storage. For a protocol or bank change, confirm a stale client can neither read nor write. Retry transient connection failures. If the check still fails after a migration, pause sync again and establish the state of the staged release and data before deciding whether to roll back. [Deploy-specific Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)
6. Publish the tested deploy by ID. Verify the public assets and bank revision, then verify save and restore with a disposable profile on the public URL. Use the same profile when proving continuity across the cutover. Check the sync responses and function logs. Restore auto-publishing if you changed it. Confirm the public app is syncing before announcing the end of the pause.

### Hosted browser smoke

From GitHub Actions, dispatch **Release smoke** on `main` at the release commit. Pass the approved Netlify deploy ID, first with `draft` once the staged function can sync, and then with `live` after publication. The live phase compares the public HTML with the approved deploy. Each phase creates its own disposable profile, verifies a saved Study answer and Theme change through the API, and reopens them in a fresh browser. Keep the two run links with the release. Use the same prepublication profile on the public URL when testing continuity across a cutover, and test stale protocol rejection separately.

The workflow writes one disposable profile per run. It uses no AWS or Netlify management credentials and leaves publication to the operator. Save the commit, deploy ID, last verified phase and next action in the release handoff so the work can resume after an interruption.

## Rollback

Before rolling back, pause and drain all progress writers. Detach the candidate deploy's invoke credential and preserve any writes received since the cutover. If learners already wrote with the new release, reconcile those changes with the previous format before restoring data, or fix the release in place and keep the writes.

Restore the previous Lambda version or load the verified ZIP from its exact S3 object version. If data changed, read the saved `VersionId` for each changed profile and write those bytes back as a new version with `aws s3api put-object --if-match` against the current ETag. Stop if a conditional restore fails. Verify the restored bytes against the frozen manifest. Restore the previous deployment's invoke access and publish it by ID if needed. Restore concurrency and verify authenticated sync on the public app.

Restore the matching fingerprint in the approved Netlify release entry after restoring Lambda. Keep automatic publishing locked until `main` matches the restored Lambda and progress format.

## Recover a v6 progress backup

Older `study-progress.json` files need offline conversion to preserve the saved review and sample settings. This creates a separate file for import from Devices.

```sh
node scripts/migrate-progress-v7.ts --backup path/to/study-progress.json --out-file path/to/study-progress-v7.json
```

## Recover a previously uploaded question bank

If Settings shows **Download saved bank**, save the original before importing or restoring a bank. Progress stays paused for that browser until it opens a valid bank. Run the offline converter and use **Import JSON bank** in the same browser and profile.

```sh
node scripts/migrate-custom-bank-v7.ts saved-questions.json converted-questions.json
```

The converter retains the bank ID and revision. If it reports retired question fields, pair the upload with its old progress export so it can also map matching question signatures. Import the converted bank first, then the converted progress.

```sh
node scripts/migrate-custom-bank-v7.ts saved-questions.json converted-questions.json \
  --progress-backup study-progress.json --out-progress converted-progress.json
```

Without a v6 export, the converter can use the browser's saved profile. Find the storage key suffix for the downloaded bank from the checkout.

```sh
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { encodeStorageId } from "./src/client/core/fingerprint.ts";
  const { id } = JSON.parse(readFileSync(process.argv[1], "utf8"));
  console.log(encodeStorageId(id));
' saved-questions.json
```

In Developer Tools → Application or Storage → Local Storage, find the entry that begins with `tum-entrepreneurship-study-profile-v2/` and ends with that suffix. If multiple profiles match, use the one whose middle component equals the value at `tum-entrepreneurship-device-sync-v1`. Copy the value to a private file and pass it as `--progress-backup`. The converter checks that its bank fingerprint matches. The key itself contains the private resume credential.

If the matching backup and browser profile are unavailable, `--bank-only` converts the bank. Records for unchanged questions can still match. Keep the originals until the imported bank and progress open.
