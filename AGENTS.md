# AGENTS.md

This is the TUM Entrepreneurship exam-study app. The Vite client runs on Netlify. Progress sync runs through a Netlify Function, a private AWS Lambda and S3. People rely on the app to keep their study progress across tabs, reloads and devices.

- **Architecture.** Read [docs/architecture.md](docs/architecture.md) before changing a module boundary, storage, sync, course content or a public URL. It maps the owners and the release contract.
- **Documentation.** Read the relevant [docs/decisions.md](docs/decisions.md) entries before revisiting a design or changing behavior. Keep committed Markdown to essential information the code cannot convey, such as a compatibility constraint or a release step. Use the smallest relevant section of an existing document.
- **Findings.** Use [docs/findings.md](docs/findings.md) for unresolved problems that maintainers need to track beyond the current PR. Record the cause and evidence. Remove the entry once resolved.
- **Releases.** Follow [docs/deployment.md](docs/deployment.md) for staging, migration and rollback.
- **Question bank.** Use [author-questions](.agents/skills/author-questions/SKILL.md) for `questions.json` or `scenario-variants.json` work.
- **Collaboration.** Work on a branch and open a PR. GitHub requires the `check` job before merging into `main`. A merge starts the Netlify release. Coordinate changes to the bank revision, progress contract or Lambda artifact before merging.
- **Backend.** The Netlify Function at `/api/progress` calls the private `entrepreneurship-study-progress` Lambda in `eu-north-1`. Lambda owns access to versioned S3 progress records. See [AWS configuration](aws/README.md) for adapter paths, access and release checks. Local development uses an in-memory store.

## Code quality

- **One owner per state change.** Trace the normal entry point through the domain rule and any writes before editing. The study controller drives study transitions, the progress store owns persistence, and screens render read-only study data. A card layout change should leave saving and sync alone. Look up the owner in the architecture map before adding a callback or second write path.
- **Interfaces that explain themselves.** Pass the data or operations a caller needs. Name reads like reads and commands like commands. Validate external data where it enters, then use typed values in domain code. Use a typed result when the caller must distinguish outcomes such as stale data, corrupt storage or a failed write.
- **One place to change a rule.** Reuse the existing owner for a setting, a scheduling rule or a content decision. Share code when the callers must follow the same rule and keep separate rules where their inputs or failure policies differ. Prefer a direct function or a small cohesive module. Add an abstraction only when you can name the duplication or coupling it removes.
- **Functions with a readable path.** Give each function one purpose a caller can describe. Keep decisions and effects visible at the call site. Split by responsibility and name the resulting functions for what they do. Use a comment only when the code cannot convey a necessary reason or invariant.
- **Guard the contract.** Serve one current app version, data format and bank revision (D15). When stored data changes shape, migrate it once and remove the old path in the same change. Document any compatibility impact or required release steps when changing the bank fingerprint, storage keys, URLs or S3 layout. Every edit to `questions.json` creates a new revision.

## How to work here

1. **Trace.** Name the result the user should see. Before changing shared rules, writes or module boundaries, identify the existing owner, affected callers and data that must survive. Sketch the supported path before adding a new owner or changing a saved format.
2. **Implement.** Extend the normal entry point and keep the diff focused on the cause. Put a recurring mistake behind an interface, type or executable check that fails on a reproduced example. Use [correct](.agents/skills/correct/SKILL.md) for a requested look across changes at a pattern of repeated corrections.
3. **Prove.** Name the observable regression and extend the smallest existing test that catches it. Use focused local checks and let the required GitHub check cover the rest. Add a [browser drive](.agents/skills/verify-app/SKILL.md) or a mutation run when it answers a specific question the normal suite leaves open. [Testing principle](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-test-behavior-not-implementation/SKILL.md)
   - On `aws-vps`, run lightweight checks only. Run required Playwright or other heavy checks in CI or on the approved isolated MacBook. Check the Mac with `ssh -o BatchMode=yes -o ConnectTimeout=5 mac-david true`. If a required Mac-only check is blocked, report it and finish the other checks while waiting.
   - For date-label tests, use full-ICU Node as CI does. Amazon Linux system Node can report `icu_small=true` and format `en-GB` as US dates.
4. **Review.** Before handoff or push, give one independent reviewer the request, base, final diff and proof. Have them trace the normal caller, the owner of any write and the behavior that could regress. Check complexity, duplication and scope. Verify findings, have the reviewer recheck fixes and record the reviewed SHA and any remaining risk. Scale the depth to the change.
5. **Release.** For an authorized release, follow the runbook through the published commit and the required live proof. If blocked, record the last verified phase and the next action. Reuse approval for the same scope when resuming.

## Autonomy

| Proceed on your own                                                | Ask David first                                                                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Code, tests, docs and config on a branch                           | Manual production deploys, Lambda updates, S3 writes and migrations, environment variables, credentials |
| Local servers, builds, read-only inspection of AWS and Netlify     | Pushing, merging (which triggers production), rewriting git history, deleting branches                  |
| Dev dependencies pinned to a version published at least 7 days ago | New runtime dependencies and user-visible behavior changes                                              |

Before an irreversible step, do a dry run and name the recovery path, such as S3 object versions, the previous Lambda version or Netlify's previous deploy.
