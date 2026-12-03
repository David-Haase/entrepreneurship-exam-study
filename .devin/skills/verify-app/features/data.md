# Data

Backups and alternative banks: download and import progress, download the question bank, import a custom JSON bank that replaces the default one in this browser, and restore the default.

## Sub-features

- **Download progress.** `#export-progress` (Settings → Progress and devices). End state: a download `study-progress.json` = `{ schemaVersion: 1, bank: <bank id>, records: { <id>: { signature, record } } }` with the answered cards; `#progress-status` `Progress file downloaded.`
- **Import progress.** `#import-progress` opens a file chooser (`#progress-file`). End state: records merge into this profile (`#questions-done` grows) and sync; `#progress-status` reads `Merged progress for 1 question.`, `Review schedule imported.`, `No question records in this file match the current bank.`, `Choose a progress file for the current question bank.` (wrong `bank` or shape) or `Choose a valid progress JSON file.` (not JSON).
- **Download questions.json.** `#download-bank` (Settings → Question bank). End state: a download `questions.json` with `schemaVersion: 1`, the bank `id`, `title`, `revision` and all 501 questions.
- **Import a custom bank.** `#import-bank` opens a file chooser (`#bank-file`); the bank must pass the app's validation (schemaVersion 1, id, title, questions with the required fields; the "Editing questions.json" help in Settings shows the shape). End state: `#bank-status` `<title> · <n> questions · imported bank.`, `#bank-title` shows the title, `#exam-date-caption` `Lecture and exam practice` without `examDate`, `#restore-bank` enabled, `#sample-settings` hidden, localStorage `tum-entrepreneurship-custom-bank-v2/<hex default bank id>` holds the bank, Study serves its cards and the custom bank survives a reload. An invalid file leaves the bank unchanged and shows `Bank not loaded: <reason>`.
- **Restore default bank.** `#restore-bank` removes the stored custom bank and reloads. End state: default title, `#bank-status` `<title> · 501 questions · default bank.`, `#restore-bank` disabled, the custom-bank key gone.

## How to get to it (user POV)

Settings (sidebar) or the header "Devices" link. Progress backup lives in "Progress and devices"; bank download, import and restore live in the "Question bank" card.

## Driving it with Playwright

- Downloads: `const { download, json } = await downloadJSON(page, page.locator("#export-progress"))`, then `download.suggestedFilename()`.
- Uploads: `chooseFile(page, page.locator("#import-progress"), download)` or `chooseFile(page, page.locator("#import-bank"), { name: "custom-bank.json", json: bank })`.
- Cross-browser import: `openInNewBrowser(browser)`, `openDevices(other.page)`, then `chooseFile` with the first browser's download.
- Restore: `reloadedBy(page, () => page.locator("#restore-bank").click())`.
- Side effects: `localStorageKeys(page)` contains or lacks `KEYS.customBankPrefix + encodeStorageId(bank.id)`; `savedProgress` and `serverProgress` after an import.
- Spec reference: `data.spec.ts` (export, bank download, import into another browser, wrong-bank import; custom bank import, I don't know, caught up, reload, restore). The `customBank` object there is a valid two-question bank to reuse.

## Gotchas

- The import paths need a file chooser; drive them through `chooseFile`, never by setting `#progress-file` or `#bank-file` directly.
- A record merges only when its `signature` matches the question in the current bank; records of revised questions are skipped and counted as no match.
- A custom bank gets its own progress profile (storage key per bank id) and no scenario samples; it replaces the default only in this browser.
- `Review schedule imported.` appears only when no question record matches and the file carries newer review settings (`@study/review-settings`).
- A custom bank without `page` fields has no slides, so its cards show `I don't know` instead of `Practice with slide`.
