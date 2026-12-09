---
name: verify-app-maintain
description: Reconcile changed feature-map entries or run a deliberate audit of the verify-app skill and harness.
disable-model-invocation: true
---

# Maintain verify-app

The target is `.agents/skills/verify-app/` and the helpers it owns in `scripts/verify/`. For a feature PR, reconcile only the affected entries against the current source, selectors and existing specs. Drive a path when an unresolved claim requires live evidence. Use the full pass when asked to audit the harness.

**Edit scope:** `.agents/skills/verify-app/**`, `scripts/verify/**`, and `docs/findings.md` for product gaps. Product code, `tests/e2e/` and `content/` stay as they are during a pass: behaviour the map describes that the app no longer shows is either doc drift (fix the map) or a product gap (record it).

## Pass

1. **Index.** Compare `features/README.md` with the files in `features/`; fix missing, extra or dead rows. Done when every feature file has exactly one row and every row has a file.
2. **Source pass.** Compare each feature file with `src/client/index.html`, `src/client/main.ts` and the specs the file names. Record the current entry points, any drift and one live recipe with an observable end state. Combine related features before assigning independent reads.
3. **Reconcile.** Merge the recipes into as few drives as practical, spot-check each cited drift in source, and sweep recent changes (`git status`, `git log -p -- src/client`) for user-facing surfaces the map lacks, naming a source path for each.
4. **Live pass**, required even when the source pass is clean. Follow verify-app with one instance and one run directory `.evidence/<run-id>-maintain/`: launch, doctor, then drive every feature at least once. For the whole pass:
   - doctor before the first drive and after every failed drive; a page stuck in an odd state gets a fresh browser context or a restarted instance;
   - after every cleanup, list the run directory to confirm the evidence survived;
   - clean the residue of a failed iteration (processes, ports) before the next attempt;
   - a doctor failure caused by skill drift is drift: fix it under the edit scope, restart what the fix invalidated, retry once, then call the pass blocked;
   - a feature counts as unreachable only with the concrete missing prerequisite and the route attempted; a prerequisite the map omits is drift;
   - re-drive every harness fix before calling it done.

   Use a targeted mutation if a named assertion's sensitivity is in doubt. Run the full mutation sweep when the audit includes suite-wide sensitivity. Final teardown comes after the last drive: `serve.ts status` prints `not running` and the run directory still lists the evidence.

5. **Triage** every finding into one class:
   - **doc drift**: the map's user-POV description, selectors or gotchas differ from the app → fix the feature file;
   - **harness gap**: working behaviour the helpers cannot launch, check or drive (including a mutation `error` line) → fix `scripts/verify/` (lint- and type-clean, invocation shown in verify-app's SKILL.md) and re-drive;
   - **product gap**: the app misbehaves → append to `docs/findings.md` (feature, observed, expected, evidence path) and leave product code alone.
6. **Outcome.** Re-read every changed file, then report exactly one:
   - **clean**: every feature had source and live coverage and nothing changed;
   - **changed**: the corrected files, each with the drive that proves it;
   - **blocked**: what stopped coverage or a safe fix.

   Add the features covered (source and live), unreachable prerequisites, product gaps recorded and the run directory. Keep pass notes in `<run>/notes.md`; the outcome is the report, with no commit or PR.
