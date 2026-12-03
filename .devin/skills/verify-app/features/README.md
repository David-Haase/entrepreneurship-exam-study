# Feature map

One file per user-facing feature of the exam-study app, written from the user's point of view and derived from `src/client/index.html`, `src/client/main.js` and the specs in `tests/e2e/`. Each file has `Sub-features` (each with the end state that proves it), `How to get to it (user POV)`, `Driving it with Playwright` and `Gotchas`.

Drives import `test`, `expect` and helpers from `tests/e2e/fixtures.ts`, so the clock reads Tuesday 1 Dec 2026 10:00 Berlin (exam 11 Dec) and dates below assume it.

| Feature                                                                        | File                                       | Suite coverage                                     |
| ------------------------------------------------------------------------------ | ------------------------------------------ | -------------------------------------------------- |
| Study: multiple choice, self-assessed, feedback, review again, park, shortcuts | [study.md](study.md)                       | `study.spec.ts`, parts of `parked`, `data`, `sync` |
| Parked list                                                                    | [parked.md](parked.md)                     | `parked.spec.ts`                                   |
| Progress dashboard and history                                                 | [progress.md](progress.md)                 | `progress.spec.ts`                                 |
| Settings: review schedule, sources, slide preview, shortcuts, question order   | [settings.md](settings.md)                 | `settings.spec.ts`, `study.spec.ts` (shortcuts)    |
| Quick tour                                                                     | [quick-tour.md](quick-tour.md)             | `tour.spec.ts`                                     |
| Slides: preview, peek, viewer, PDF links                                       | [slides.md](slides.md)                     | `slides.spec.ts`                                   |
| Scenario samples                                                               | [scenario-samples.md](scenario-samples.md) | `variants.spec.ts`                                 |
| Sync: device key, resume link, start fresh, sync status                        | [sync.md](sync.md)                         | `sync.spec.ts`                                     |
| Data: progress and bank export/import, custom bank, restore default            | [data.md](data.md)                         | `data.spec.ts`                                     |
| Navigation and layout: modes, filters, mobile panel, sidebar                   | [navigation.md](navigation.md)             | `navigation.spec.ts`                               |

Storage keys a proof reads (constants in `fixtures.ts` `KEYS`): progress lives in localStorage under `tum-entrepreneurship-study-profile-v2/<device key>/<hex bank id>` (`progressKey`, `savedProgress`); the tab's view (mode, filters, queue, sorts, question order, drafts) lives in sessionStorage under the same key; preferences have their own `tum-entrepreneurship-*-v1` keys.
