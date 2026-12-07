# AGENTS.md

This is the TUM Entrepreneurship exam-study app. The Vite client runs on Netlify. Progress sync runs through a Netlify Function, a private AWS Lambda and S3. People rely on the app to keep their study progress across tabs, reloads and devices.

- **Architecture.** Read [docs/architecture.md](docs/architecture.md) before changing a module boundary, storage, sync, course content or a public URL. It maps the owners and the release contract.
- **Documentation.** Read the relevant [docs/decisions.md](docs/decisions.md) entries before revisiting a design or changing behavior. Keep committed Markdown to essential information the code cannot convey, such as a compatibility constraint or a release step. Use the smallest relevant section of an existing document.
- **Findings.** Use [docs/findings.md](docs/findings.md) for unresolved problems that maintainers need to track beyond the current PR. Record the cause and evidence. Remove the entry once resolved.
- **Releases.** Follow [docs/deployment.md](docs/deployment.md) for staging, migration and rollback.
- **Question bank.** Use [author-questions](.agents/skills/author-questions/SKILL.md) for `questions.json` or `scenario-variants.json` work.
- **Collaboration.** Work on a branch and open a PR. GitHub requires the `check` job to pass before merging into `main`. A merge starts the Netlify production release. Coordinate changes to the question bank, progress format or AWS code with the release operator before merging.
- **Backend.** The Netlify Function at `/api/progress` calls the private `entrepreneurship-study-progress` Lambda in `eu-north-1`. Lambda owns access to versioned S3 progress records. See [AWS configuration](aws/README.md) for adapter paths, access and release checks. Local development uses an in-memory store.

## Code quality

- **One owner per state change.** Trace the normal entry point through the domain rule and any writes before editing. The study controller drives study transitions, the progress store owns persistence, and screens render read-only study data. A card layout change should leave saving and sync alone. Look up the owner in the architecture map before adding a callback or second write path.
- **Interfaces that explain themselves.** Pass the data or operations a caller needs. Name reads like reads and commands like commands. Validate external data where it enters, then use typed values in domain code. Use a typed result when the caller must distinguish outcomes such as stale data, corrupt storage or a failed write.
- **One place to change a rule.** Reuse the existing owner for a setting, a scheduling rule or a content decision. Share code when the callers must follow the same rule and keep separate rules where their inputs or failure policies differ. Prefer a direct function or a small cohesive module. Add an abstraction only when you can name the duplication or coupling it removes.
- **Functions with a readable path.** Give each function one purpose a caller can describe. Keep decisions and effects visible at the call site. Split by responsibility and name the resulting functions for what they do. Use a comment only when the code cannot convey a necessary reason or invariant.
- **Guard the contract.** Serve one current app version, data format and bank revision (D15). When stored data changes shape, migrate it once and remove the old path in the same change. Document any compatibility impact or required release steps when changing the bank fingerprint, storage keys, URLs or S3 layout. Every edit to `questions.json` creates a new revision.

## How to work here

1. **Trace.** Identify the owner, callers and data that must survive before changing shared code. Compare the same user path before and after a structural refactor.
2. **Implement.** Reuse the normal entry point and keep the diff focused on the cause. Put a recurring mistake behind a type, lint rule, test or module boundary. Turn an operation you need a second time into a script under `scripts/` and document its invocation.
3. **Prove.** Choose focused checks based on what could regress. Use [verify-app](.agents/skills/verify-app/SKILL.md) when a local browser drive would add evidence beyond CI. Use `npm run verify:mutations` when you need to establish that the browser suite detects a specific regression.
   - **Full ICU.** Date-label tests expect `en-GB` output. A Node built with `small-icu` (check `node -p process.config.variables.icu_small`), such as the Amazon Linux system package, formats `en-GB` as US dates and fails them. Use a Node with full ICU, as CI does.
   - **Make each test earn its place.** Name the observable regression each new test catches. Extend the smallest existing test that can catch it. Add a separate case only if it covers a distinct regression the suite would otherwise miss and survives a refactor that preserves behavior. Remove overlapping cases. Use a focused verification drive if the lasting benefit does not justify the setup and maintenance. [Testing principle](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-test-behavior-not-implementation/SKILL.md).
4. **Review.** Every change needs an audit by an independent review agent before handoff or push. Give the reviewer the request, base revision, final diff and verification evidence. Have them trace the affected callers and assess both the quality of the code and the behavior it delivers.
   - **Maintainability.** Check that functions have a clear purpose, module boundaries separate responsibilities, and interfaces say what callers need to know. Trace each affected state write to its sole owner. Look for duplicate rules and abstractions that add work. Identify where the next related change belongs.
   - **Correctness.** Check the requested behavior and existing contracts. Where relevant, inspect saved data, errors, retries and concurrent writes. Verify that tests catch observable regressions and that docs match the code and release procedure.
   - **Close the review.** Reproduce or verify each finding yourself and decide how to address it. Have the reviewer recheck the fixes. Record the evidence and any remaining risk in the handoff.

## Autonomy

| Proceed on your own                                                | Ask David first                                                                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Code, tests, docs and config on a branch                           | Manual production deploys, Lambda updates, S3 writes and migrations, environment variables, credentials |
| Local servers, builds, read-only inspection of AWS and Netlify     | Pushing, merging (which triggers production), rewriting git history, deleting branches                  |
| Dev dependencies pinned to a version published at least 7 days ago | New runtime dependencies and user-visible behavior changes                                              |

Before an irreversible step, do a dry run and name the recovery path, such as S3 object versions, the previous Lambda version or Netlify's previous deploy.
