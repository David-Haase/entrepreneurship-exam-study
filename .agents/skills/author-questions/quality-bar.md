# Question quality bar

Reference for authoring, reviewing, and hardening questions and scenario samples. An **outsider** is a sharp student who skipped the course; a **sibling** is an adjacent concept from the same course.

Fix defects that make an item easy, ambiguous, or off-slide; prioritize exam readiness over harmless stylistic quirks. Use the lecturer's exact current-semester slide labels exclusively.

## 1. The outsider test and giveaway taxonomy

Ask: _Could a sharp outsider solve this reliably from common sense, English cues, or structure?_ Rewrite every item failing any check below:

1. **Off-course outsider distractors.** Draw every distractor from a prominent **sibling** topic inside the same syllabus (replacing any off-syllabus topic an outsider can eliminate by scope alone).
2. **Self-answering stems and lexical echoes.** Either share stem keywords across all options or express the keyed concept in distinct terms from the stem (removing unique keyword/synonym echoes such as "higher-level" → "initial" or naming a framework principle in the stem when options restate it).
3. **Padded option tails.** Use crisp, un-padded slide labels when testing taxonomies so every option stays consistent with the stem.
4. **Sensible distractors.** Make every distractor a reasonable everyday business move, common misconception, or competing-model intuition (e.g., 50/50 split, positional counter-anchor, standard fixed-price contract).
5. **Balanced certainty register.** Distribute certainty words evenly across keys and distractors—both absolutes (`always`, `never`, `only`, `purely`, `exclusively`, `solely`, `entirely`, `impossible`) and hedges (`can`, `may`, `typically`).
6. **Parallel structure and grammar.** Match part of speech, clause count, and register across all four options (e.g., four parallel noun phrases such as `"Proprietary benchmark database"` alongside `"Individual assessment design"`, or four gerund phrases). Repeat option prefixes/slots only in a symmetric `2×2` matrix with an even modal distribution.
7. **Matched option lengths.** Keep option lengths and clause counts tightly balanced; use parentheticals `(...)` or second clauses across all four options or in none.
8. **Exam-authentic stem framing.** Anchor stems in frameworks, authors, cases, or guest speakers (`"According to the lecture..."`, `"In Klotz et al.'s (2014) framework..."`, `"In our guest lecture with..."`).

## 2. Distractor craft

Build all three distractors from four real-exam mechanisms:

1. **Sibling-concept swap.** Place the accurate definition or outcome of an adjacent course concept as a distractor (e.g., economies of scope vs. scale; appraisal vs. informational support; mood-congruent memory vs. mood-dependent retrieval).
2. **One-word precision twist.** Alter one load-bearing word in an exact slide label (e.g., `"Values and Vision"` vs. `"Values and Mission"`, `"Sustainability Costs"` vs. `"Social Costs"`, `"generate financial profit"` vs. `"create future goods and services"`).
3. **Competing intuition.** In applied scenarios, craft distractors around intuitive business practices (causal planning, equal upfront splits, transactional procurement) that conflict with the taught model or empirical evidence.
4. **Flipped axis or swapped group.** Invert a causal direction, lifecycle stage, or stakeholder side (e.g., users vs. paying customers in multi-sided platforms, startup vs. growth roles, backward vs. forward equity criteria).

## 3. Framework semantics and question mix

- **Parent-framework placement.** Ask where a concrete variable or action sits inside a multi-part model (e.g., Input vs. Team Process vs. Team Emergent State vs. Venture Outcome; Front End vs. Back End; Search vs. Access vs. Transfer).
- **Cross-block coherence.** Test how changing one decision constrains neighboring blocks in a framework (e.g., shifting a Customer Segment to enterprise buyers and identifying the clashing Channel, Relationship, or Cost Structure move).
- **Guest-to-theory bridges.** Connect guest ventures to core course models (effectuation, BMC, resource mobilization, Ansoff growth, scaling).
- **Negative/inversion mix.** Include ~15–20% clear negative stems (`NOT`, `INCORRECT`, `UNLIKELY` in ALL CAPS) where the single wrong option reads as authoritative. Write four substantive options for generated items; reserve `All/None of the above` for the anti-autopilot sample pattern in [`scenario-samples.md`](scenario-samples.md).

## 4. Explanations and slide accuracy

- Write 2–3 direct sentences grounded in the exact slide (`lecture` + `page`), explaining **why the key holds** and **why the closest sibling distractor fails**.
- Verify every `page`, `slideTitle`, and cited diagram/table against the rendered slide PNG. When a linked PDF page appears visually blank because of animation overlays over an intact PDF text layer, document that source quirk in the explanation so Slide Preview stays clear.
- Align every invented scenario with the empirical direction of any cited paper (ensuring the example matches both the general slide rule and the cited study's actual finding).

## 5. Quantitative deterministic gate

Run a script enforcing these checks before blind verification:

| Check                                                         | Bound                                                            | Notes                                                                                                                                                              |
| ------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Schema & uniqueness                                           | `0` errors (hard)                                                | Validate via `decodeBank` / `decodeVariants`; enforce 4 unique non-empty options for generated/samples (`decodeBank` does not check uniqueness).                   |
| Option length ratio (`len(correct) / mean(len(distractors))`) | Ideal `0.80–1.20×`; `0.75–1.30×` (hard)                          | Sole exemption: samples reusing a canonical card's exact un-padded taxonomy labels verbatim (ratio equals canonical).                                              |
| Strictly-longest-correct rate                                 | `<= 28%` across batch (target `20–25%`)                          | Flags residual length bias across batches `>= 20`.                                                                                                                 |
| Answer-index balance                                          | `20–30%` per index `0–3` for batches `>= 20`                     | Rotate indices across newly authored items and `v2`/`v3` pairs.                                                                                                    |
| Distractor-only absolutes                                     | `0` items with `>= 2` distractor absolutes and `0` in key (hard) | Regex over `always\|never\|only\|purely\|exclusively\|solely\|entirely\|impossible`.                                                                               |
| Raw slide/table citations in stems                            | `0` (hard)                                                       | Regex: `\b(slide\|lecture\|table\|page)\s*\d+\b` in stems.                                                                                                         |
| Banned external terms                                         | `0` (hard)                                                       | Course-specific list of off-slide nicknames discovered during slide export.                                                                                        |
| Positional option pinning                                     | Strictly `options[3]` (hard)                                     | `shuffleOptionOrder` in `src/client/core/card.ts` pins only `/^(All\|None) of the above\b/i` to the bottom; use that exact opening wording whenever including one. |
| Holdout similarity (coordinator-only)                         | Token Jaccard `< 0.35` vs. holdout exams (hard)                  | Manually inspect and clear or rewrite every pair `>= 0.35`.                                                                                                        |
