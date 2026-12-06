import {
  answer,
  choice,
  currentCard,
  expect,
  nextQuestion,
  openApp,
  savedProgress,
  setFilter,
  test,
  type Page
} from "./fixtures.ts";

async function expectHeadingNearTop(page: Page) {
  const transcript = page.getByRole("region", { name: "Recording transcript" });
  const heading = transcript.locator(".transcript-passage h3");
  await expect
    .poll(async () => {
      const [panelBox, headingBox] = await Promise.all([transcript.boundingBox(), heading.boundingBox()]);
      return panelBox && headingBox ? headingBox.y - panelBox.y : -1;
    })
    .toBeGreaterThanOrEqual(0);
  await expect
    .poll(async () => {
      const [panelBox, headingBox] = await Promise.all([transcript.boundingBox(), heading.boundingBox()]);
      return panelBox && headingBox ? headingBox.y - panelBox.y : 999;
    })
    .toBeLessThanOrEqual(48);
}

async function expectAssistedTranscript(page: Page) {
  const second = await currentCard(page);
  expect(second.question.kind).toBe("recording");
  await page.getByRole("button", { name: /Practice with transcript/ }).click();
  await expect(page.locator("#transcript-range")).toHaveText("Cited passage · 00:10:35–00:14:35");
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
  await expect(passage.locator("h3")).toHaveText("Cited passage · 00:05:59–00:07:54");
  await expect(passage).toContainText(/construction/i);
  await expect(page.getByRole("link", { name: "Open PDF" })).toBeHidden();
  await expectHeadingNearTop(page);
  await transcript.focus();
  await page.keyboard.press("Space");
  await expect(page.locator("#question-title")).toHaveText(first.stem);
  await nextQuestion(page);

  await expectAssistedTranscript(page);
});

async function pauseNextTranscript(page: Page, remainingFailures = 0) {
  let failures = remainingFailures;
  let gate: Promise<void> | undefined;
  let release: (() => void) | undefined;
  await page.route("**/transcripts/*.srt", async route => {
    await gate;
    if (failures > 0) {
      failures -= 1;
      await route.fulfill({ status: 503 });
      return;
    }
    await route.continue();
  });
  return {
    hold() {
      gate = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release() {
      release?.();
      gate = undefined;
    }
  };
}

async function retryByKeyboard(page: Page, transcripts: Awaited<ReturnType<typeof pauseNextTranscript>>) {
  transcripts.hold();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Loading transcript…")).toBeVisible();
  transcripts.release();
}

test("a delayed transcript load preserves an in-flight answer click and keyboard focus on narrow screens", async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await setFilter(page, "origin", "recording");
  const transcripts = await pauseNextTranscript(page);
  transcripts.hold();

  const card = await currentCard(page);
  await page.getByRole("button", { name: /Practice with transcript/ }).click();
  const target = choice(page, card.answer ?? 0);
  await target.scrollIntoViewIfNeeded();
  const beforeBox = await target.boundingBox();
  expect(beforeBox).not.toBeNull();
  if (!beforeBox) return;
  await page.mouse.move(beforeBox.x + beforeBox.width / 2, beforeBox.y + beforeBox.height / 2);
  await page.mouse.down();
  await expect(target).toBeFocused();
  transcripts.release();
  await expect(page.locator("#transcript-range")).toBeVisible();
  expect(await target.evaluate(element => element.isConnected)).toBe(true);
  await expect(target).toBeFocused();
  const afterBox = await target.boundingBox();
  expect(afterBox && Math.abs(afterBox.y - beforeBox.y)).toBeLessThanOrEqual(1);
  await page.mouse.up();
  await expect(page.locator("#feedback-title")).toHaveText("Practiced with transcript");
  await expect
    .poll(async () => (await savedProgress(page))?.records?.[card.id])
    .toMatchObject({ lastResult: "assisted" });
});

test("an unavailable recording transcript leaves the answer scored and can retry after answering", async ({ page }) => {
  await openApp(page);
  await setFilter(page, "origin", "recording");
  const transcripts = await pauseNextTranscript(page, 3);
  await page.getByRole("button", { name: /Practice with transcript/ }).click();
  await expect(page.getByText("Transcript unavailable.")).toBeVisible();
  await expect(page.locator("#slide-peek-note")).toBeHidden();
  await page.getByRole("button", { name: "Hide transcript" }).click();
  await expect(page.getByRole("button", { name: /Practice with transcript/ })).toBeVisible();

  const card = await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect(page.getByText("Transcript unavailable.")).toBeVisible();
  await expect
    .poll(async () => (await savedProgress(page))?.records?.[card.id])
    .toMatchObject({ lastResult: "correct", recallCorrect: 1 });

  const retry = page.getByRole("button", { name: "Retry" });
  await retry.focus();
  await retryByKeyboard(page, transcripts);
  await expect(retry).toBeVisible();
  await expect(retry).toBeFocused();

  await retryByKeyboard(page, transcripts);
  await expect(page.locator("#transcript-range")).toHaveText("Cited passage · 00:05:59–00:07:54");
  await expect(page.getByRole("region", { name: "Recording transcript" })).toBeFocused();
  await expectHeadingNearTop(page);
});

test("an answered recording transcript stays open across resize with automatic previews off @mobile", async ({
  page
}) => {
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
  await expect(transcript.getByRole("heading")).toHaveText("Cited passage · 00:05:59–00:07:54");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(transcript).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(transcript).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(transcript).toBeHidden();
});
