---
name: author-questions
description: Course question-bank authoring and QA. Use when building or reviewing questions.json from slides and past exams, pruning overhead, hardening distractors or blind-verifying items, or authoring scenario-variants.json.
---

# Author exam-grade course questions

Build, prune, harden, and sample question banks under `content/courses/<course>/`.

A **holdout** is the newest 1–2 past exams reserved as untouched learner mock exams (kept strictly inside the coordinator for calibration and similarity checks; subagents see only older in-bank exams, and every authored item stays independent of holdout items). A **shard** is a top-tier reasoning subagent wave (highest available tier, paced 3–4 concurrent subagents) owning 1–2 lectures or 10–21 sample cards. The **gate** is the deterministic script check in [`quality-bar.md`](quality-bar.md#5-quantitative-deterministic-gate) (schema, quantitative bounds, and coordinator-only holdout similarity). A **blind** check verifies shuffled options under opaque codes with no answer key, explanation, or parent item. **Blind-clean** means 100% blind cold-solve accuracy (zero key mismatches), zero unresolved blocking defects (serious flaws, `second_defensible` answers, or holdout leakage), and a batch `exam_level` rate matching or exceeding real past exams (**parity**).

## Core invariants

- **Exam transfer over trivia.** Test conceptual distinctions, applied scenarios, and framework placement (where a concept sits inside its parent model and how it contrasts with siblings) over memorized percentages, chart coordinates, or slide minutiae.
- **Verbatim past exams.** Keep `original` past-exam stems, options, and official keys literal; fix only verified citation or explanation errors (for a pure explanation fix on an existing bank without a revision bump, use `explanationOverrides` in `course.json`).
- **Model and script discipline.** Run Python/Node scripts for slide export, linting, shuffling, and schema validation. Reserve top-tier reasoning models for authoring, pruning, hardening, and blind verification; restrict cheap/lite models strictly to verified mechanical extraction (they emit placeholder answers on blind solving and scoring).
- **Repo release contract.** Check [docs/architecture.md](../../../docs/architecture.md) and [src/client/core/bank-schema.ts](../../../src/client/core/bank-schema.ts) before modifying course files. Planned `questions.json` edits require updating `questions.json`'s `revision`, `currentBank` in [src/shared/progress.ts](../../../src/shared/progress.ts), affected `course.json` metadata/overrides, and pinned hashes in [tests/content/bank.test.ts](../../../tests/content/bank.test.ts). Adding `scenario-variants.json` leaves `questions.json` byte-identical.

## 1. Build or review a course bank (`questions.json`)

Use the full bank workflow for a new bank or a broad rewrite. For a scoped batch, inspect the affected sources and new or rewritten items. For a verbatim past-paper import, compare every stem, option and key against the official paper, then use step 6. For deletions only, use the pruning workflow and preserve the signatures of retained items.

1. **Stage and export.** Work on scratch copies, leaving source files untouched. Export every current-semester lecture and guest deck to page PNGs and extracted text, writing a manifest that flags image-only or visually dense decks for mandatory PNG inspection. Extract older in-bank past exams separately from coordinator-only holdout exams.
   _Done when scratch copies hold page PNGs, extracted text, and a visual-deck manifest for every current deck, and older in-bank past exams are extracted separately from coordinator-only holdout exams._
2. **Lint and calibrate.** Read [`quality-bar.md`](quality-bar.md). Measure baseline metrics from [`quality-bar.md`](quality-bar.md#5-quantitative-deterministic-gate) plus graph/number density on the draft bank against real past exams. Write a course rubric on disk anchored in verbatim older past-exam exemplars for every major question archetype plus concrete defect examples from the draft bank.
   _Done when baseline metrics are logged on disk and the rubric includes verbatim older past-exam exemplars for every archetype plus the draft bank's top defect classes._
3. **Author or review in shards.** Dispatch shards with only their assigned slide text/PNGs, mapped questions plus lint flags, older past-exam exemplars for those lectures, and the rubric. Each shard inspects every content slide (including all flagged PNGs), keeps `original` items verbatim, classifies generated items (`keep`, `rewrite`, or `drop`), fills uncovered testable gaps (including framework-placement semantics and guest-to-theory bridges), and runs a schema/lint self-check.
   _Done when every lecture shard writes a schema-valid JSON accounting for every mapped ID (originals verbatim, generated items marked `keep`/`rewrite`/`drop`) and every testable slide concept after inspecting all flagged PNGs._
4. **Clear the gate.** Merge shards and run the gate script.
   _Done when `decodeBank` and every [`quality-bar.md`](quality-bar.md#5-quantitative-deterministic-gate) hard bound pass with zero errors and every holdout pair with token Jaccard `>= 0.35` is manually cleared or rewritten._
5. **Harden and blind-verify.** Run Workflow 3.
   _Done when Workflow 3's completion criteria pass._
6. **Integrate and verify.** Write updated files under `content/courses/<course>/`, regenerate previews (`npm run render:slide-previews -- content/courses/<course>/questions.json content/courses/<course>/public` on Node 22) if needed for changed slide citations, and update revision and metadata pins when `questions.json` changes. Run the affected content and static checks. Use CI for the full check and add a focused browser drive when the change affects a specific user journey that CI misses. Follow [docs/deployment.md](../../../docs/deployment.md) for a coordinated cutover.
   _Done when the tests pass, the PR states the final question count and impact on retained signatures, and release authorization is established before cutover._

## 2. Prune study overhead

1. **Benchmark against real exams.** Read [`pruning-rubric.md`](pruning-rubric.md). Compare per-lecture generated counts, graph/chart mention rate, exact-number rate, and raw slide-citation rate against real past-exam topic shares, and set a numeric target count for every lecture.
   _Done when past-exam shares, baseline bank metrics, and a numeric target count for every lecture are recorded._
2. **Triage relevance in shards.** Dispatch shards with [`pruning-rubric.md`](pruning-rubric.md) and each lecture's in-bank past exams to assign every generated item one tier (`keep` with optional `clean_note`, `cut_overhead` plus one category, or `cut_borderline`) and a one-line justification.
   _Done when every generated item has one tier (with category on `cut_overhead` and `clean_note` where warranted) and a concrete justification._
3. **Verify coverage safety and apply approved cuts.** Confirm zero conceptual regressions against current slides and coordinator-only holdout exams. Present `cut_overhead` and `cut_borderline` separately with per-lecture totals for approval. Remove only approved IDs (plus matching entries in `scenario-variants.json`, and check `course.json` `tour`/`explanationOverrides`), leaving all retained questions field-identical so unchanged progress signatures survive. Finish with Workflow 1 Step 6.
   _Done when zero conceptual regressions are verified against slides and holdout exams, the human approves itemized `cut_overhead`/`cut_borderline` lists, only approved IDs (and matching `scenario-variants.json` entries) are removed while retained questions stay field-identical, and Workflow 1 Step 6 passes._

## 3. Harden and blind-verify

1. **Adversarial hardening.** Read [`quality-bar.md`](quality-bar.md). Audit target items in shards against `quality-bar.md` §1–§4, upgrading soft, giveaway-prone, or off-voice items while leaving sharp items unchanged. Merge and clear the gate.
   _Done when every target lecture shard has been audited against `quality-bar.md` §1–§4 and the merged bank clears the §5 gate._
2. **Blind cold-solve (100% of new or rewritten items).** Shuffle options (pinning `/^(All|None) of the above\b/i` to index 3), assign opaque codes, and strip keys, explanations, and parent items. Dispatch independent top-tier blind solvers over ~60–90 item packets reading only their packet and slide text; each solver emits `picked`, `confidence`, `difficulty` (`too_easy` | `exam_level` | `flawed`), `ambiguity` (`none` | `minor` | `serious`), `second_defensible`, and a one-sentence `issue_note`. Triage flags into **blocking defects** (`mismatch`, `flawed`, `serious` ambiguity, `second_defensible`) and **non-blocking polish** (minor wording/sourcing notes and `too_easy` tells).
   _Done when 100% of target items have verified non-placeholder blind-solver outputs from stripped, shuffled packets and all blocking defects plus worthwhile polish items are queued._
3. **Blind Exam Turing Test.** Mix ~40–50 verbatim in-bank past-exam originals with ~50–60 stratified new/hardened items under opaque codes and shuffled options. Have an independent top-tier judge rate every item on `difficulty` and `guess` (`real_original` | `generated`), grading difficulty consistently regardless of guessed origin. Compute per-group `exam_level`, `too_easy`, and `flawed` rates, adding any `flawed` item (blocking) and—if below parity or clear tells stand out—`too_easy` items to the fix queue.
   _Done when 100% of the mixed packet is rated, parity rates are computed per group, and blocking or parity-gap items are queued._
4. **Surgical fixes and bounded re-check.** Fix all blocking defects first, plus any straightforward `minor` or `too_easy` tells worth polishing, then clear the gate. Because blind difficulty ratings are non-deterministic and even real past exams score substantial `too_easy` rates, cap blind convergence: run at most **one targeted blind re-check** covering only items edited for blocking defects (or a parity spot-check when below baseline). Do not loop extra blind waves or re-run the Turing Test for isolated minor wording tweaks or residual `too_easy` opinions once blocking defects are resolved, parity meets or exceeds past exams, and the coordinator judges the edited items sound.
   _Done when all blocking defects are resolved, batch `exam_level` parity meets or exceeds the past-exam baseline, the gate clears with zero errors, and any final minor polishes are directly verified by the coordinator without spinning further blind waves._

## 4. Author rotating scenario samples (`scenario-variants.json`)

1. **Filter eligible cards.** Read [`scenario-samples.md`](scenario-samples.md) and `eligibleForSamples` in [src/client/core/bank-schema.ts](../../../src/client/core/bank-schema.ts). Select only transferable 4-option graded scenario or classification cards from the live bank.
   _Done when every selected ID passes `eligibleForSamples` against live `questions.json` and every include/skip decision matches `scenario-samples.md` §1._
2. **Author `v2` and `v3` in shards.** Dispatch shards with slide text, [`quality-bar.md`](quality-bar.md), and [`scenario-samples.md`](scenario-samples.md) to author two distinct-domain samples per card matching `decodeSample` in `bank-schema.ts`. Resolve any cross-shard domain or twin-original collisions after merging, then clear the gate.
   _Done when every selected card has schema-valid `v2`/`v3` clearing the gate and cross-shard domain and twin-group collisions are resolved._
3. **Blind-verify and integrate.** Run Workflow 3 Steps 2–4 across all authored samples. Run an optional side-by-side `v1`/`v2`/`v3` slide-preview and explanation pass if drift is suspected. Write `content/courses/<course>/scenario-variants.json` and run focused content/static checks (`npm run format:check`, `npm run lint`, `npm run typecheck`, and `node --test "tests/content/**/*.test.ts"`).
   _Done when blind verification is `blind-clean`, `git diff -- content/courses/<course>/questions.json` is empty, and focused content/static checks pass._
