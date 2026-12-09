# Exam

Open **Exam** from the study navigation. The builder draws a timed sample. **Past exam** follows one paper in its question order and can leave out historical questions. A running attempt stays in the current browser and pauses when the learner leaves Exam.

## Driving it with Playwright

- Use `switchMode(page, "exam")` and the setup's Start control. Select **Past exam** and `#exam-past-paper` for the whole-paper path. Assert the displayed question order, pace or eligibility only as relevant to the change.
- Answer, submit and confirm through the user controls. Look for the graded review and the new entry in Progress. Use `serverProgress` to check the completed attempt and `savedProgress` to verify Study records stayed intact.
- For a race, open a second page in the same context. Replace the active attempt there and assert the first tab's submit dialog closes. Use `exam.spec.ts` for the working selectors and existing coverage.
