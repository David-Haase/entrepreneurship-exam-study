# Working on the exam-study app

- Before changing storage, sync, course content, a public URL or a module boundary, follow the caller to its [existing owner](docs/architecture.md). Name the behavior that must survive the change. Reuse an existing writer or control when it already does the job.
- Before designing a fix, step back as the codebase's architect. Name the class of problem behind this instance and the structure or assumption that produces it. Prefer the change that makes the whole class impossible: one owner that callers derive from, a type, a lint or test check, or deleting the path. Patch locally when the cause is local. Keep a compensating mechanism, such as a parallel path, sync hook or reconciliation, only for a required case the structural fix gets wrong.
- For a behavior change, check the relevant [design decision](docs/decisions.md). Record lasting constraints there and unresolved, reproduced problems in [findings](docs/findings.md). Remove resolved findings.
- For question-bank or scenario edits, follow [the question-writing guide](.agents/skills/author-questions/SKILL.md).
- Choose the smallest test that fails on the reported mistake and passes on a valid case. Use the [browser guide](.agents/skills/verify-app/SKILL.md) when input timing, focus or interaction between tabs needs a real browser. For a requested audit of repeated review feedback, use [correct](.agents/skills/correct/SKILL.md).
- Before push or handoff, give the [independent reviewer](.agents/agents/architecture-auditor.md) the request, base, final diff and proof. Recheck fixes with them and report the reviewed commit and any material gap.

## Permissions and release

- When the user questions complexity during a release, pause at a safe point and revisit the design before advancing the rollout.
- Work on a branch and open a PR. Get David's approval to push, merge, rewrite history, delete branches, add runtime dependencies or change user-visible behavior. Pin new development dependencies to a version published at least seven days ago.
- Read-only AWS and Netlify inspection is allowed. Get approval for manual production deploys, Lambda updates, S3 writes or migrations, environment variables and credentials. Dry-run irreversible steps and identify the rollback point. Reuse approval when resuming the same scope.
- Coordinate bank revision, progress protocol or Lambda changes before merge. For authorized releases, follow the [runbook](docs/deployment.md) through live verification. If blocked, record the last verified step.
- On the AWS VPS run lightweight checks only. Run required heavy tests in CI or on the isolated MacBook. Check connectivity with `ssh -o BatchMode=yes -o ConnectTimeout=5 mac-david true`. If a required Mac-only check is blocked, report it and wait. Use full-ICU Node for date-label tests.
