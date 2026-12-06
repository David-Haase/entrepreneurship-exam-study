import {
  answer,
  currentCard,
  expect,
  nextQuestion,
  openApp,
  savedProgress,
  setFilter,
  test,
  type Page
} from "./fixtures.ts";

async function expectAssistedTranscript(page: Page) {
  const second = await currentCard(page);
  expect(second.question.kind).toBe("recording");
  await page.getByRole("button", { name: /Practice with transcript/ }).click();
  await expect(page.locator("#transcript-range")).toHaveText("Cited passage · 00:10:00–00:14:21");
  await page.getByRole("button", { name: "Hide transcript" }).click();
  await expect(page.locator("#transcript-preview")).toBeHidden();
  await expect(page.getByRole("button", { name: /Show transcript again/ })).toBeVisible();
  await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Practiced with transcript");
  await expect
    .poll(async () => (await savedProgress(page))?.records?.[second.id])
    .toMatchObject({ lastResult: "assisted" });
}

test("recording cards show their own highlighted transcript and track assisted practice", async ({ page }) => {
  await openApp(page);
  await setFilter(page, "origin", "recording");
  await expect(page.locator("#origin-filter .filter-value")).toHaveText("Recordings");
  const first = await currentCard(page);
  expect(first.id).toBe("G5-REC-01");
  const transcript = page.getByRole("region", { name: "Recording transcript" });
  const passage = transcript.locator(".transcript-passage");
  await expect(transcript).toBeHidden();

  await answer(page, "correct");
  await expect(transcript).toBeVisible();
  await expect(passage.locator("h3")).toHaveText("Cited passage · 00:05:51–00:08:41");
  await expect(passage).toContainText(/construction/i);
  await expect(page.getByRole("link", { name: "Open PDF" })).toBeHidden();
  await expect.poll(() => transcript.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await transcript.focus();
  await page.keyboard.press("Space");
  await expect(page.locator("#question-title")).toHaveText(first.stem);
  await nextQuestion(page);

  await expectAssistedTranscript(page);
});

test("an unavailable recording transcript leaves the answer eligible for scoring", async ({ page }) => {
  await openApp(page);
  await setFilter(page, "origin", "recording");
  await page.route("**/transcripts/*.srt", route => route.fulfill({ status: 503 }));
  await page.getByRole("button", { name: /Practice with transcript/ }).click();
  await expect(page.getByText("Transcript unavailable.")).toBeVisible();
  await expect(page.locator("#slide-peek-note")).toBeHidden();
  await page.getByRole("button", { name: "Hide transcript" }).click();
  await expect(page.getByRole("button", { name: /Practice with transcript/ })).toBeVisible();

  const card = await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect
    .poll(async () => (await savedProgress(page))?.records?.[card.id])
    .toMatchObject({ lastResult: "correct", recallCorrect: 1 });
});

test("an answered recording transcript can be opened with automatic previews off @mobile", async ({ page }) => {
  await openApp(page);
  await setFilter(page, "origin", "recording");
  const toggle = page.locator("#toggle-transcript");
  await expect(toggle).toBeHidden();
  await answer(page, "correct");
  const transcript = page.getByRole("region", { name: "Recording transcript" });
  await expect(transcript).toBeHidden();
  await expect(toggle).toHaveText("Show transcript");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(transcript.getByRole("heading")).toHaveText("Cited passage · 00:05:51–00:08:41");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(transcript).toBeHidden();
});
