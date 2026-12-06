# Rotating scenario samples (`scenario-variants.json`)

Reference for Workflow 4: adding `v2` and `v3` practice samples so spaced-repetition reviews force conceptual transfer instead of story pattern-matching.

## 1. Eligibility filter

First run `eligibleForSamples` in [src/client/core/bank-schema.ts](../../../src/client/core/bank-schema.ts) against the live `questions.json` for the enforced machine contract.

Then apply the pedagogical filter — include **only** genuine scenario, vignette, or classification cards where swapping the surface domain forces real conceptual transfer:

- **Include (`generated`, `lecture`, and vetted `original` scenario cards):** Fictional founder, startup, team, negotiation, or product vignettes and 4-vignette classification items (e.g., opportunity triggers, effectuation vs. causation, BMC blocks/coherence, BATNA/ZOPA/influence tactics, team conflict/vesting, circular R-strategies, Ansoff/scaling). Adapted practice versions of `original` past-exam scenarios live solely here so Sample 1 stays verbatim.
- **Skip (keep canonical Sample 1 only):**
  - Named real-world course or guest cases (swapping the company destroys the tested course fact).
  - Class-specific memorized lecture keys (an idiosyncratic lecture example whose answer relies on how the lecturer framed that specific case).
  - Pure definitions, model-structure lists, empirical meta-analyses, and chart readings (paraphrasing adds little transfer and risks wording drift).

## 2. Authoring rules for `v2` and `v3`

Match `decodeSample` in [src/client/core/bank-schema.ts](../../../src/client/core/bank-schema.ts) for each `[v2, v3]` entry; omit slide metadata because the app inherits the canonical slide preview.

1. **Exact conceptual and slide alignment.** Both `v2` and `v3` test the exact same decision rule as Sample 1 and resolve cleanly against the canonical slide preview (`lecture` + `page`).
2. **Three distinct domains.** Place `v1`, `v2`, and `v3` in three unrelated industries and operational mechanisms, varying concrete sectors (industrial, healthcare, logistics, retail, hardware, mobility, services) across shards.
3. **Twin-original independence.** When past exams repeat the same scenario across semesters (e.g., identical 3D-printing/surgeon cards across papers), give every variant across the whole twin group a distinct profession, industry, and mechanism so each variant reads as an independent case.
4. **Single-defensible-key isolation.**
   - Hold competing variables equal when isolating one principle (e.g., hold existing means equal when isolating affordable loss; establish shared mission and future focus when isolating missing relevance; keep the founder's background strictly in Domain A for a pure network-recognition item).
   - Verify every number and inequality in quantitative scenarios (BATNA, ZOPA, marginal-cost scaling), making any higher-value outside option unambiguously unavailable.
   - Reorder multi-part sequences and swap actor slots (`Founder A` vs. `Founder B`, `Year 1` vs. `Year 2`) between `v2` and `v3` so slot positions rotate across samples.
5. **Keeping vs. rewriting options.**
   - **Domain-neutral taxonomy labels** (e.g., four R-strategies, four influence tactics, four social-support types): reuse the exact un-padded slide labels (updating pronouns/entity labels only where needed) and vary the correct index across `v2` and `v3`.
   - **Scenario-embedded options** (4-vignette classifications or vignette-specific actions): rewrite all four options at full [`quality-bar.md`](quality-bar.md) rigor, rotating `answer` evenly across `0–3`.
6. **Breaking `"All of the above"` autopilot.** When a canonical past-exam card keys `"All of the above."`, keep `"All of the above."` at `options[3]` (per [`quality-bar.md`](quality-bar.md#5-quantitative-deterministic-gate)) as a **wrong** distractor on `v2` alongside one qualifying case and two substantial non-qualifying corporate moves, and author four concrete options on `v3`.
7. **Variant-specific explanations.** Write a fresh 2–3 sentence explanation grounded exclusively in `v2`/`v3`'s actors, numbers, and closest sibling distractor.
