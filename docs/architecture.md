# Architecture

The browser stores study progress locally. Netlify forwards sync requests to a private Lambda, which owns access to versioned S3 progress. Local preview uses an in-memory store. [Design decisions](decisions.md) · [Release runbook](deployment.md)

## Where changes belong

| Change                                       | Owner                                                                                                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Card layout, labels or controls              | [Card view model](../src/client/core/card-view.ts) and [study screen](../src/client/ui/study/).                                                                                                                          |
| Study transition, review schedule or session | [Study commands](../src/client/core/study-actions.ts) and the [study controller](../src/client/state/study-controller.ts). Screens receive read-only frames.                                                             |
| Saved progress, imports or sync              | [Progress store](../src/client/state/progress-store.ts), [sync client](../src/client/state/sync.ts) and [wire schema](../src/shared/progress.ts). Sync merges records without replacing the open card or response draft. |
| Resume-profile preferences                   | [Preferences store](../src/client/state/preferences.ts) and [schema](../src/shared/preferences.ts). Sync them on the course bank's document even when the learner uses an imported bank.                                 |
| Exam mode                                    | [Exam rules](../src/client/core/exam/), [active exam store](../src/client/state/exam-store.ts) and [attempt schema](../src/shared/exams.ts).                                                                             |
| Slide references                             | [Shared slide selection](../src/shared/reference-slide.ts) serves both the app and preview generator.                                                                                                                    |

[ESLint](../eslint.config.ts) enforces import boundaries, effect ownership and function limits. [CI](../.github/workflows/ci.yml) runs the cycle and behavior tests.

## Contract

- A bank content change changes its network release revision and can invalidate per-question progress. Keep existing question signatures when preserving progress. [Bank identity](../src/client/core/fingerprint.ts) · [Release revision check](../scripts/lib/course.ts)
- Treat [browser storage keys](../src/client/state/storage-keys.ts), the S3 key layout, the key-derivation salt and published URLs as compatibility surfaces. Existing backups, resume links and tabs can outlive a deployment.
- Keep one active wire format and course revision. Use the [cutover runbook](deployment.md) to coordinate format changes and run one-time conversions outside the live request path. [D15](decisions.md#d15-one-current-release-and-progress-format)
