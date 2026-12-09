# Sync

Progress syncs to `/api/progress` under a random per-browser device key. A private resume link carries the key to another browser; "Start fresh" switches to a new key. On the verification instance the API is the real proxy and handler over an in-memory store.

## Sub-features

- **Device key.** Created on first load: 64 lowercase hex characters in localStorage `tum-entrepreneurship-device-sync-v1`.
- **Sync requests.** A GET on load, then GET and PUT after each change (PUT only when the local snapshot differs). `bank` selects the active question set. `bankRevision` and `progressVersion` identify the app release, including on an uploaded bank. Saves carry JSON and every request carries the bearer key. Saved `reviewSettings` and `sampling` live at the top level of the progress document. Profile `preferences` live on the course bank document, including when a custom bank is active. `#sync-status` (Settings → Progress and devices) reads `Progress synced.` and `serverProgress` returns the records and settings, with `revision` incremented once per PUT.
- **Sync status texts and visible notices.** `Syncing…`, `Progress synced.`, `Saved on this device. Sync will retry when you return.` (network or server failure), `Saved on this device. Reload to sync with the updated question bank.` (HTTP 410 on GET or PUT). HTTP 410 on GET or PUT and an external bank revision in another tab show the visible `#app-notice` (`role="alert"`) banner with a `Reload` button (`#notice-reload`). Unreadable local progress stays byte-identical in `localStorage` and shows the `#app-notice` recovery banner with `Use synced copy` (`#notice-use-synced`) and `Start fresh` (`#notice-start-fresh`).
- **Copy resume link.** Header `#copy-resume` (shown once the bank loads) or `#settings-copy-resume`. End state: clipboard holds `<origin>/#pair=<key>`, the button reads `Resume link copied` for 2 s, `#announcement` `Resume link copied. Keep it private.` When the clipboard is blocked: Settings opens with `#progress-tools` open, `#pair-panel` visible and `#pair-url` focused with the link.
- **Open a resume link.** In another browser `<origin>/#pair=<key>` adopts the key, removes the hash (URL becomes `<origin>/`), shows "Opening your study progress" while it syncs, then restores `#questions-done`, `#parked-count`, history, parked list, review and sampling settings, and profile preferences. An incomplete link clears the hash, suppresses the first-run tour, and opens Settings → Progress and devices with `#progress-status` `This resume link is incomplete.`
- **Start fresh.** `#open-reset` opens `#reset-dialog` with `#old-resume-link` (current link) and `#copy-old-resume`; Cancel keeps the key; `#confirm-reset` ("Start at zero") clears all `tum-entrepreneurship-*` keys from both `localStorage` and `sessionStorage`, stores a new key and reloads. End state: new 64-hex key, `#questions-done` `0/513`, old profile/preference/session keys gone, server empty for the new key and unchanged for the old one.

## How to get to it (user POV)

Sync runs by itself. The header shows "Copy resume link"; the header "Devices" link opens Settings → "Progress and devices", which holds the sync status, the resume link button and "Start fresh".

## Driving it with Playwright

- `openApp(page)` already waits for the first GET and `Progress synced.`; `openDevices(page)` opens the device panel.
- Requests: collect with `page.on("request", call => { if (isProgressCall(call.url())) calls.push(call); })`; assert with `expectProgressRequest(call, await deviceKey(page), "GET" | "PUT")`.
- Server state: `serverProgress(request, key)`; poll it with `expect.poll` after a change.
- Clipboard: `stubClipboard(page, "accept" | "reject")` before `openApp`, then `copiedText(page)`.
- Second browser: `openInNewBrowser(browser, link)` (close its `context` in `finally`).
- Start fresh: `reloadedBy(page, () => page.locator("#confirm-reset").click())`.
- Spec reference: `sync.spec.ts` (v7 GET/PUT, copy, blocked clipboard, resume link restoring records and top-level settings, start fresh clearing all app keys).
- Spec reference: `protocol-tabs.spec.ts` (409 retry, 410 GET/PUT reload banner, invalid resume link suppressing tour, external bank revision block, corrupt storage recovery banner, cross-tab answer/bank/`localStorage.clear()` sync, Web Lock `pending-progress`).

## Gotchas

- The in-memory store lives as long as the `vite preview` process: a restart empties every server profile, and keys from earlier drives return `{ revision: 0, records: {} }`.
- Headless Chromium has no usable clipboard; stub it, the production boundary the app already isolates.
- Device keys are lowercase 64-hex only; uppercase keys are rejected.
- Two tabs of one browser share the key, preferences and progress through `storage` events; a key change in one tab reloads the other, and `localStorage.clear()` resets the other tab cleanly back to defaults.
