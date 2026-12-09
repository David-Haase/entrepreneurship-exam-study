# Feature map

One file per user-facing feature of the exam-study app, written from the user's point of view and derived from `src/client/index.html`, `src/client/` and the specs in `tests/e2e/`. Each file has `Sub-features` (each with the end state that proves it), `How to get to it (user POV)`, `Driving it with Playwright` and `Gotchas`.

Drives import `test`, `expect` and helpers from `tests/e2e/fixtures.ts`, so the clock reads Tuesday 1 Dec 2026 10:00 Berlin (exam 11 Dec) and dates below assume it.

| Feature                                                                        | File                                       | Suite coverage                                         |
| ------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------ |
| Study: multiple choice, self-assessed, feedback, review again, park, shortcuts | [study.md](study.md)                       | `study.spec.ts`, `navigation-parked.spec.ts`, `sync`   |
| Exam: build a timed attempt, take a past paper, review results                 | [exam.md](exam.md)                         | `exam.spec.ts`                                         |
| Parked list                                                                    | [parked.md](parked.md)                     | `navigation-parked.spec.ts`                            |
| Progress dashboard and history                                                 | [progress.md](progress.md)                 | `progress.spec.ts`                                     |
| Settings: review schedule, sources, slide preview, shortcuts, question order   | [settings.md](settings.md)                 | `settings-data.spec.ts`, `study.spec.ts` (shortcuts)   |
| Quick tour                                                                     | [quick-tour.md](quick-tour.md)             | `tour.spec.ts`                                         |
| Slides: preview, peek, viewer, PDF links                                       | [slides.md](slides.md)                     | `slides-variants.spec.ts`, `navigation-parked.spec.ts` |
| Scenario samples                                                               | [scenario-samples.md](scenario-samples.md) | `slides-variants.spec.ts`                              |
| Sync: device key, resume link, start fresh, sync status, notices, tabs         | [sync.md](sync.md)                         | `sync.spec.ts`, `protocol-tabs.spec.ts`                |
| Data: progress and bank export/import, custom bank, restore default            | [data.md](data.md)                         | `settings-data.spec.ts`                                |
| Navigation and layout: modes, filters, mobile panel, sidebar                   | [navigation.md](navigation.md)             | `navigation-parked.spec.ts`                            |

Use `savedProgress(page)` for the bank-scoped local record, `savedPreference(page, name)` for resume-profile preferences and `serverProgress(request, key)` for sync. The tab's view, including mode and active filters, uses sessionStorage.
