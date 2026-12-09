# Data

Backups and alternative banks: download and import progress, download the question bank, import a custom JSON bank that replaces the default one in this browser, and restore the default.

## Sub-features

- **Download progress.** `#export-progress` (Settings → Progress and devices). End state: a download `study-progress.json` = `{ schemaVersion: 1, bank: <bank id>, records: { <id>: { signature, record } }, reviewSettings?, sampling? }` with the answered cards and top-level saved settings; `#progress-status` `Progress file downloaded.`
- **Import progress.** `#import-progress` opens a file chooser (`#progress-file`). End state: records and top-level settings merge into this profile (`#questions-done` grows) and sync; `#progress-status` reads `Merged progress for 1 question.`, `Settings imported.`, `No question records in this file match the current bank.`, `Choose a progress file for the current question bank.` (wrong `bank` or shape) or `Choose a valid progress JSON file.` (not JSON).
- **Download questions.json.** `#download-bank` (Settings → Question bank). End state: a download `questions.json` with strict keys `{ schemaVersion: 1, id, revision, questions }` and all 513 questions (course title, lecture names, exam date and source files live in `course.json`).
- **Import a custom bank.** `#import-bank` opens a file chooser (`#bank-file`); the bank must pass the app's strict validation (only `schemaVersion: 1`, `id`, `questions`, and optional `revision`; extra fields like `title` or `lectureNames` are rejected). End state: `#bank-status` `<course title> · <n> questions · imported bank.`, `#restore-bank` enabled, `#sample-settings` hidden, localStorage `tum-entrepreneurship-custom-bank-v2/<hex default bank id>` holds the bank, Study serves its cards and the custom bank survives a reload. An invalid file leaves the bank unchanged and shows `Bank not loaded: <reason>`.
- **Restore default bank.** `#restore-bank` removes the stored custom bank and reloads. End state: `#bank-status` `<course title> · 513 questions · default bank.`, `#restore-bank` disabled, the custom-bank key gone.
- **Recover an unreadable saved bank.** Settings opens with **Download saved bank**, **Import JSON bank** and **Restore default bank**. The download contains the original saved text. Study and progress writes are paused until the user imports a valid bank or restores the default. The [v7 release runbook](../../../../docs/deployment.md#recover-a-previously-uploaded-question-bank) covers offline conversion and reimport.

## How to get to it (user POV)

Settings (sidebar) or the header "Devices" link. Progress backup lives in "Progress and devices"; bank download, import and restore live in the "Question bank" card.

## Driving it with Playwright

- Downloads: `const { download, json } = await downloadJSON(page, page.locator("#export-progress"))`, then `download.suggestedFilename()`.
- Uploads: `chooseFile(page, page.locator("#import-progress"), download)` or `chooseFile(page, page.locator("#import-bank"), { name: "custom-bank.json", json: bank })`.
- Cross-browser import: `openInNewBrowser(browser)`, `openDevices(other.page)`, then `chooseFile` with the first browser's download.
- Restore: `reloadedBy(page, () => page.locator("#restore-bank").click())`.
- Side effects: `localStorageKeys(page)` contains or lacks `KEYS.customBankPrefix + encodeStorageId(bank.id)`; `savedProgress` and `serverProgress` after an import.
- Spec reference: `settings-data.spec.ts` (v7 export/import, strict `questions.json` download, wrong-bank import, strict custom bank validation, import, I don't know, caught up, reload, restore).

## Gotchas

- The import paths need a file chooser; drive them through `chooseFile`, never by setting `#progress-file` or `#bank-file` directly.
- A record merges only when its `signature` matches the question in the current bank; records of revised questions are skipped and counted as no match.
- A custom bank gets its own progress profile (storage key per bank id) and no scenario samples; it replaces the default only in this browser.
- `Settings imported.` appears when the imported file changes preferences, review settings or sampling settings and no question record or exam is merged.
- A custom bank without `page` or hosted `transcript` references has no slide or transcript preview, so its cards show `I don't know` instead of `Practice with slide` or `Practice with transcript`.
