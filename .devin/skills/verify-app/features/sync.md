# Sync

Progress syncs to `/api/progress` under a random per-browser device key. A private resume link carries the key to another browser; "Start fresh" switches to a new key. On the verification instance the API is the real proxy and handler over an in-memory store.

## Sub-features

- **Device key.** Created on first load: 64 lowercase hex characters in localStorage `tum-entrepreneurship-device-sync-v1`.
- **Sync requests.** A GET on load, then GET and PUT after each change (PUT only when the local records differ). Every call has `bank`, `generation=2`, `bankRevision`, `progressVersion=6`, `Authorization: Bearer <key>`, `Content-Type: application/json`. End state: `#sync-status` (in Settings → Progress and devices) reads `Progress synced.`; `serverProgress` returns the records with `revision` incremented once per PUT.
- **Sync status texts.** `Syncing…`, `Progress synced.`, `Saved on this device. Sync will retry when you return.` (network or server failure), `Saved on this device. Reload to sync with the updated question bank.` (HTTP 410).
- **Copy resume link.** Header `#copy-resume` (shown once the bank loads) or `#settings-copy-resume`. End state: clipboard holds `<origin>/#pair=<key>`, the button reads `Resume link copied` for 2 s, `#announcement` `Resume link copied. Keep it private.` When the clipboard is blocked: Settings opens with `#progress-tools` open, `#pair-panel` visible and `#pair-url` focused with the link.
- **Open a resume link.** In another browser `<origin>/#pair=<key>` adopts the key, removes the hash (URL becomes `<origin>/`), shows "Opening your study progress" while it syncs, then the same `#questions-done`, `#parked-count`, history and parked list as the first browser. An incomplete link opens Settings with `#progress-status` `This resume link is incomplete.`
- **Start fresh.** `#open-reset` opens `#reset-dialog` with `#old-resume-link` (current link) and `#copy-old-resume`; Cancel keeps the key; `#confirm-reset` ("Start at zero") stores a new key and reloads. End state: new 64-hex key, `#questions-done` `0/501`, server empty for the new key and unchanged for the old one.

## How to get to it (user POV)

Sync runs by itself. The header shows "Copy resume link"; the header "Devices" link opens Settings → "Progress and devices", which holds the sync status, the resume link button and "Start fresh".

## Driving it with Playwright

- `openApp(page)` already waits for the first GET and `Progress synced.`; `openDevices(page)` opens the device panel.
- Requests: collect with `page.on("request", call => { if (isProgressCall(call.url())) calls.push(call); })`; assert with `expectProgressRequest(call, await deviceKey(page), "GET" | "PUT")`.
- Server state: `serverProgress(request, key)`; poll it with `expect.poll` after a change.
- Clipboard: `stubClipboard(page, "accept" | "reject")` before `openApp`, then `copiedText(page)`.
- Second browser: `openInNewBrowser(browser, link)` (close its `context` in `finally`).
- Start fresh: `reloadedBy(page, () => page.locator("#confirm-reset").click())`.
- Spec reference: `sync.spec.ts` (reload persistence, request shape, copy, blocked clipboard, resume in a new browser, start fresh).
- Spec reference: `tabs.spec.ts` (shared answer progress, tab-local view state, imported banks, and reload during a pending save).
- Spec reference: `protocol.spec.ts` (409 retry, 410 local save, invalid resume link, and external bank revision block).

## Gotchas

- The in-memory store lives as long as the `vite preview` process: a restart empties every server profile, and keys from earlier drives return `{ revision: 0, records: {} }`.
- Headless Chromium has no usable clipboard; stub it, the production boundary the app already isolates.
- "Start fresh" may leave old localStorage entries behind, and an invalid resume link can open together with the first-run tour (unchecked candidate bugs, `docs/findings.md` items 6 and 7).
- The server hashes keys as sent, so upper- and lower-case versions of a hand-edited key open different profiles (item 8); the app itself writes lowercase.
- Two tabs of one browser share the key and progress through `storage` events; a key change in one tab reloads the other.
