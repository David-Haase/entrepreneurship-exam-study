# Architecture decisions

The [architecture map](architecture.md) describes the current code. The [v7 pull request](https://github.com/Loligplayer33/entrepreneurship-exam-study/pull/1) holds the refactor and rollout history.

## Client and progress service

David and the architecture review chose strict TypeScript, Vite and plain DOM modules. The app keeps state in the browser and uses one API, so server rendering would add complexity. Keeping domain rules independent of the UI lets a contributor replace individual screens.

Netlify can invoke the private Lambda, and the Lambda owns bucket access. S3 conditional writes protect concurrent saves. That stack meets the app's storage needs, and the same API runs with an in-memory store locally. The architecture review chose to document the existing resources because they rarely change and importing them into an infrastructure tool would add migration risk. [Adapter configuration](../aws/README.md).

## Course content

David and the architecture review chose one folder per course. Keep names, exam dates and hosted source paths out of the question bank so editing them leaves its revision intact. Separate scenario variants from the bank so wording edits can preserve progress. The hosted paths are part of the [release contract](architecture.md#contract).

David approved scoring S25-1, S25-16 and S25-19 using the official key. The v7 migration reset the earlier signatures for just those cards. S25-1 follows the official answer, Data, while the lecture also lists user-generated content as a derivative currency. [Migration test](../tests/server/migrate-progress-v7.test.ts).

The latest papers and historical exam material (`historicalLectures` in `course.json`) are opt-in. Learners can hide lecture questions. These choices follow the resume link. The study bank filters their visibility in Practice, History, Parked and Progress, while storage, sync and backups use the full bank and one progress profile. Exams always include the latest papers. Hidden historical and lecture questions leave random exams. Whole papers can include historical questions. Every exam score leaves out the questions hidden at viewing time without changing the saved attempt. Each non-default scope keeps its own practice session key, so the default key stays compatible with saved sessions. Hidden cards keep their review schedule and return overdue when shown again.

## Build and packaging

Hashed build files use `/static/` because `/assets/` holds question figures. Immutable caching applies only to the hashed files. CSS minification stays off to preserve the font license and media queries that older Safari understands. The preview generator uses pinned PDF and WebP tooling for reproducible outputs. [Preview tests](../tests/content/slide-previews.test.ts).

AWS runs one ESM Lambda bundle. The build prefers ESM SDK modules and supplies `createRequire` for dependencies that need it. Netlify's packaging includes the pinned Lambda SDK so it runs the version the tests cover. [Lambda bundle test](../tests/server/lambda-bundle.test.ts) · [Netlify bundle test](../tests/server/netlify-bundle.test.ts).

## D15 One current release and progress format

David chose one live release and stored format so every tab follows the same rules. Reads and writes require the current progress version and course release revision even for uploaded question sets. The proxy checks the browser's release and Lambda checks the invoking deployment's release before accessing storage. Stale requests return 410 and the app asks the learner to reload.

Stable keys, conditional writes and per-question signatures preserve progress across reloads. When existing data needs conversion, use a one-time migration with writers paused. Additive fields that accept existing documents can still require a coordinated rollout and a plan for rollback after new writes. The app offers the original file when an uploaded bank cannot be read. [Release and recovery steps](deployment.md) · [Lambda release checks](../tests/server/lambda-bundle.test.ts).

The synced starting sample raised the progress version to 9. An absent choice means Sample 1, so stored progress needs no migration. Roll out Lambda and Netlify together before enabling writes from the new client. If a rollback to v8 is needed after v9 saves, remove `sampling.startSample` from the latest affected documents while writers are paused.

Progress version 10 adds an optional `preferences` section to the course bank's progress document. Its settings follow the resume link across banks and merge independently by timestamp. The browser imports its legacy settings with timestamp zero into its existing profile. Explicit edits take priority. Existing v9 cloud documents need no migration. Roll out Lambda and Netlify together. After v10 writes, a rollback to v9 must remove the `preferences` section from affected live documents while writers are paused.

Progress version 12 keeps one score history per card. Overall, Today and seven-day accuracy count the same scored Study attempts, including retries and self-assessments. Keep the seven most recent scored study dates for the charts and carry older totals forward. The existing latest-review merge carries the score history with the card. The chart includes earlier totals when the saved dates place the whole total within the period, and identifies gaps in the daily breakdown. Existing documents need no migration. Older tabs must reload after the coordinated Lambda and Netlify rollout. The stored browser revision includes the progress version so stale tabs also stop writing when they see the new local record. Lifetime counts remain readable on rollback. Preserve new-format writes before rollback because the old app drops the dated history when it next saves a record.

## Study state ownership

David chose one owner for each state change. The controller applies commands and prepares the frame. The progress store merges and saves records, including imports and sync updates. The renderer draws from prepared, read-only data. This lets layout work stay local to the screen and keeps saving independent of a redraw. [Controller tests](../tests/unit/study-controller.test.ts) · [Progress store tests](../tests/unit/progress-store.test.ts).

David requested a reversible pause for scheduled reviews. It is a preference shared through the resume link, like new question order. Study holds due cards and restores the mix of reviews and new cards on resume. New retries count cards available when they are queued. Pausing can bring an already queued retry forward. Due dates and the due count still reflect the saved review schedule.

## Exam mode

Malte proposed timed mock exams and David chose to keep them apart from Study: exam answers never change Study records, schedules or filters. The exam in progress stays in this browser, and the storage lock orders changes from its tabs. Completed exams sync in the progress document's `exams` list, merged by attempt ID, kept to the newest 50 and included in backups. When a document would exceed the 1 MiB request limit, sync leaves out the oldest exams so Study records always upload.

Adding `exams` raised the progress version to 8. Version 7 tabs could not decode such a document, so the proxy and Lambda now refuse stale reads as well as writes. Lambda and Netlify must be rolled out together. Saved v7 documents need no migration. [Exam tests](../tests/unit/exam.test.ts).

David wants Space and Enter to submit in every question mode. A click leaves focus on the exam answer, so Space or Enter on a focused answer selects it and moves on. Other focused exam controls keep their own Space and Enter for keyboard users. [Shortcut tests](../tests/unit/card-view-shortcuts.test.ts).

## Production builds from main

David chose PRs for collaboration and automatic Netlify publication from `main`. The Netlify site holds the approved Lambda fingerprint and invoke credential. A production build copies the credential into its own deploy store only after matching the AWS bundle. This keeps credential access in Netlify and preserves the deploy-specific runtime setup. Use this site only for builds from trusted `main`.
