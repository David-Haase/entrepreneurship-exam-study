# Parked list

Cards set aside from Study with "Park for later", listed in the Parked mode where they can be searched, sorted, reopened and unparked.

## Sub-features

- **Count badge.** `#parked-count` on the Parked mode button shows the number of parked cards and is hidden at zero.
- **List.** `#parked-list` rows `[data-parked-question="<id>"]` with `.history-stem` and `.history-meta` (`<origin> · <lecture> · Multiple choice|Written response`). End state: `#parked-summary` reads `2 parked questions`; empty: `Park a question in Study to find it here.` with `#parked-filters` hidden.
- **Search, origin filter, sort.** `#parked-search` (all words must match stem, concept, origin, lecture, format), `#parked-origin` (`all`, `original`, `generated`, `lecture`), `#parked-sort` (`recent` default, `oldest`, `lecture`, `attempts`). End state: `#parked-summary` `1 of 2 parked questions` or `No matches among 2 parked questions.`; row order follows the sort.
- **Open a parked card.** Clicking a row starts a parked session from that row onward. End state: `#parked-view` hidden, the card in `#question-view`, `#parked-actions` visible, `#park-question` reads `Unpark question`; on the last parked card `#next-question` reads `Back to Parked`.
- **Unpark.** End state: `#announcement` `Question unparked.`, back on the list with focus on the next parked row, count decremented, record `parked: false` locally and on the server; the card returns to Study.
- **Back to Parked.** `#parked-back` returns to the list with focus on the card's row.

## How to get to it (user POV)

In Study, press "Park for later" on a card. Open the Parked mode in the sidebar (bookmark icon). Parked also opens from Progress: queuing a parked card for review unparks it (see [progress.md](progress.md)).

## Driving it with Playwright

- Park through the UI: `openApp(page)`, `currentCard(page)`, `page.locator("#park-question").click()`, then `switchMode(page, "parked")`.
- Selectors: `#parked-summary`, `#parked-list .history-stem`, `[data-parked-question="<id>"]`, `#parked-search`, `#parked-origin`, `#parked-sort`, `#parked-actions`, `#parked-back`, `#park-question`, `#announcement`.
- Side effects: `savedProgress(page)` → `.records[id].parked`; `serverProgress(request, await deviceKey(page))` → `.records[id].record.parked`.
- Spec reference: `navigation-parked.spec.ts` (list, search, sort, open, unpark, back); `sync.spec.ts` (parked state restored in a second browser).

## Gotchas

- The suite never drives `#parked-origin` or the `lecture`/`attempts` sorts; a proof of them has no spec to copy.
- The parked sort is remembered per tab (sessionStorage view), not across tabs.
- Parking counts toward `#questions-done` and removes the card from Study until it is unparked.
- `#parked-filters` stays hidden until at least one card is parked.
