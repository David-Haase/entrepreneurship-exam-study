# Browser test entry points

Copy the preconditions and assertions from the existing spec. Read [fixtures.ts](../../../../tests/e2e/fixtures.ts) for the clock, seeded answers and tour setup.

| Behavior                                      | Begin with                                                                                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Study, answers, shortcuts and review          | [Study](../../../../tests/e2e/study.spec.ts), [review pause](../../../../tests/e2e/review-pause.spec.ts)                                                                                    |
| Exam timer, past papers and saved attempts    | [Exam](../../../../tests/e2e/exam.spec.ts)                                                                                                                                                  |
| Modes, filters, parking and mobile controls   | [Navigation and parking](../../../../tests/e2e/navigation-parked.spec.ts), [filters](../../../../tests/e2e/multi-select-filters.spec.ts)                                                    |
| Progress history and charts                   | [Progress](../../../../tests/e2e/progress.spec.ts)                                                                                                                                          |
| Settings, exports and custom banks            | [Settings and data](../../../../tests/e2e/settings-data.spec.ts)                                                                                                                            |
| Tour and first-run focus                      | [Tour](../../../../tests/e2e/tour.spec.ts)                                                                                                                                                  |
| Slide links, scenario samples and transcripts | [Slides and variants](../../../../tests/e2e/slides-variants.spec.ts), [recordings](../../../../tests/e2e/recordings.spec.ts)                                                                |
| Resume links, tabs and stale or corrupt data  | [Sync](../../../../tests/e2e/sync.spec.ts), [protocol and tabs](../../../../tests/e2e/protocol-tabs.spec.ts), [resume during bank switch](../../../../tests/e2e/resume-bank-switch.spec.ts) |

For a chart behavior, assert the selected view and its labels or details. Use a screenshot for a visual change to the canvas. For keyboard journeys, move focus through the UI before pressing the key. Exercise imports through the file chooser, and inspect PDF links through their destinations.
