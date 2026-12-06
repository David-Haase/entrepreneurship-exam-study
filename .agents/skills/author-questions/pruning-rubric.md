# Exam-relevance pruning rubric

Reference for Workflow 2: trimming **overhead** so a question bank reflects what the actual exam values.

## 1. Empirical calibration

- **Per-lecture exam weight.** Count how many questions per exam each regular and guest lecture carries (plus variance across semesters). Weight generated budgets inversely to in-bank original coverage: regular lectures with 15–25 verbatim originals need fewer generated clones; current-semester guest lectures absent from older exams need lean coverage proportional to their ~1–3 questions per exam.
- **Chart and number density.** Measure how often real exams reference graphs, tables, or numbers. Real exams typically test **high-level qualitative takeaways** (direction of relationship, dispersion, qualitative tradeoff). Compare the generated bank's graph-term, exact-number, and raw slide-citation rates directly against real past exams.
- **Guest-lecture depth.** Calibrate each guest deck to the ~1–3 exam questions a guest speaker typically receives, keeping only core value/business-model/framework items and bridges to core theory.

## 2. Classification tiers

### `keep` — High-yield exam core

- Tests a core definition, distinction, or framework placement matching real exam rigor.
- Tests realistic applied transfer not already covered identically by an in-bank `original`.
- Tests a major qualitative takeaway from a central study, table, or diagram.
- For guest lectures: tests core offering, business model, major pivot/lesson, central framework, or bridge to a core course theory.
- Attach a brief `clean_note` on any `keep` item whose stem contains an awkward raw slide citation or unnecessary exact number so Workflow 3 polishes it.

### `cut_overhead` — Definite low-yield overhead

Tag every `cut_overhead` item with exactly one primary category:

1. `graph_chart_number_trivia` — exact percentages, counts, bar heights, country/industry coordinates, outlier-sensitivity quirks, or statistical cutoff footnotes tested from memory without a figure.
2. `slide_trivia_and_minutiae` — decorative opener slides, sticky-note color codes, minor abbreviations, hardware SKUs, obscure vendor/portfolio names, historical decade brackets, or current-events citation trivia.
3. `guest_lecture_overdetail` — secondary/tertiary guest slides far beyond the exam's guest-question share (ecosystem logos, detailed KPI dashboards, multi-step internal program catalogs).
4. `redundant_subangle` — a 3rd/4th/5th question slicing a concept already solidly covered by in-bank `original` questions plus 1–2 stronger `keep` generated items.
5. `low_yield_off_exam_focus` — tangential background slides, institutional welcome slides, or pedantic edge-case distinctions with near-zero exam probability.

### `cut_borderline` — Optional secondary consolidation

Valid, accurate questions that are secondary enough (or a nice-to-have second angle on a covered topic) to trim when optimizing exam ROI per study hour. Present `cut_overhead` and `cut_borderline` separately so the human can choose between cutting definite overhead alone or adopting the leaner core.
