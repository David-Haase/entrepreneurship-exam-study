import {
  KEYS,
  expect,
  expectSnapshot,
  openApp,
  openDevices,
  reloadApp,
  requireValue,
  studyData,
  test,
  type Page
} from "./fixtures.ts";

async function expectStep(page: Page, counter: string, title: string, next: string) {
  await expect(page.locator("#tour-counter")).toHaveText(counter);
  await expect(page.locator("#tour-title")).toHaveText(title);
  await expect(page.locator("#tour-next")).toHaveText(next);
}

test.describe("first run", () => {
  test.use({ tourSeen: false });

  test("quick tour opens once, walks through every step and stays closed after reload", async ({ page }) => {
    const { bank, variants } = await studyData();
    const exampleId =
      "W23-27" in variants ? "W23-27" : requireValue(Object.keys(variants)[0], "sampled example question id");
    const example = requireValue(
      bank.questions.find(question => question.id === exampleId),
      "sampled example question"
    );
    const samples = requireValue(variants[exampleId], `scenario samples for ${exampleId}`);
    const tour = page.locator("#quick-tour");
    const next = page.locator("#tour-next");

    await openApp(page);
    await expect(tour).toBeVisible();
    expect(await page.evaluate(key => localStorage.getItem(key), KEYS.tour)).toBe("seen");

    // Step 1: a sample question with shuffled answers numbered 1-4 and a slide helper on 5.
    await expectStep(page, "1 of 6", "Try a sample question", "Review options");
    await expect(page.locator("#tour-back")).toBeHidden();
    const answers = tour.locator("[data-tour-answer]");
    await expect(answers.locator(".choice-letter")).toHaveText(["1", "2", "3", "4"]);
    await expect(page.locator("#tour-peek-label")).toHaveText("Practice with slide");
    await tour.getByRole("button", { name: "Channels", exact: true }).click();
    await expect(page.locator("#tour-score")).toHaveText(
      "The answer is Revenue Streams. The other blocks describe who you serve, how you reach them, or what you need."
    );
    await expect(tour.getByRole("button", { name: "Revenue Streams", exact: true })).toHaveClass(/choice-correct/);
    await expect(tour.getByRole("button", { name: "Channels", exact: true })).toHaveClass(/choice-incorrect/);
    for (const button of await answers.all()) await expect(button).toBeDisabled();
    await expect(page.locator("#tour-peek")).toBeHidden();
    await expectSnapshot(page, "tour-sample-question.png", { fullPage: false });

    // Step 2: review/park explanations and the expanded slide viewer.
    await next.click();
    await expectStep(page, "2 of 6", "Choose what comes back", "Show sampling");
    await expect(page.locator("#tour-back")).toBeVisible();
    await page.locator("#tour-review").click();
    await expect(page.locator("#tour-review-note")).toHaveText(
      "Sample queued. In Study, this returns after 10–15 other questions when the queue allows."
    );
    await page.locator("#tour-park").click();
    await expect(page.locator("#tour-review-note")).toHaveText(
      "Sample parked. In Study, you can bring it back from the Parked tab."
    );
    await page.locator("#tour-expand-slide").click();
    await expect(page.locator("#slide-viewer")).toBeVisible();
    await expect(page.locator("#slide-viewer-title")).toHaveText("Opportunity development and planning");
    await expect(page.locator("#slide-viewer-pdf")).toHaveAttribute("href", "slides/L4.pdf#page=11");
    await expect(page.locator("#slide-viewer-image")).toHaveAttribute("src", "slide-previews/L4-11.webp");
    await page.locator("#close-slide-viewer").click();
    await expect(page.locator("#slide-viewer")).toBeHidden();
    await expect(tour).toBeVisible();

    // Step 3: sample rotation, previewing the real Settings view behind the walkthrough.
    await next.click();
    await expectStep(page, "3 of 6", "See how samples rotate", "Show Progress");
    await expect(tour).toHaveAttribute("data-walkthrough", "");
    await expect(page.locator("#settings-view")).toBeVisible();
    await expect(page.locator("#sample-settings")).toHaveAttribute("data-tour-highlight", "");
    const exam = example.kind === "original";
    await expect(page.locator("#tour-sample-status")).toHaveText("Sample 1/3");
    await expect(page.locator("#tour-sample-stem")).toHaveText(example.stem);
    if (exam) await expect(page.locator("#tour-exam-wording")).toHaveText("Original wording");
    await page.locator("#tour-next-sample").click();
    await expect(page.locator("#tour-sample-status")).toHaveText(exam ? "Practice sample 2/3" : "Sample 2/3");
    await expect(page.locator("#tour-sample-stem")).toHaveText(requireValue(samples[0], "first tour sample").stem);
    if (exam) await expect(page.locator("#tour-exam-wording")).toHaveText("Modified");
    await expectSnapshot(page, "tour-sample-rotation.png", { fullPage: false });
    await page.locator("#tour-next-sample").click();
    await expect(page.locator("#tour-sample-stem")).toHaveText(requireValue(samples[1], "second tour sample").stem);
    await page.locator("#tour-next-sample").click();
    await expect(page.locator("#tour-sample-status")).toHaveText("Sample 1/3");

    // Steps 4-6 preview Progress, Parked and the device panel.
    await next.click();
    await expectStep(page, "4 of 6", "Find your progress", "Show Parked");
    await expect(page.locator("#history-view")).toBeVisible();
    await expect(page.locator("#history-title")).toHaveAttribute("data-tour-highlight", "");
    await next.click();
    await expectStep(page, "5 of 6", "Return to parked cards", "Show Devices");
    await expect(page.locator("#parked-view")).toBeVisible();
    await expect(page.locator("#history-title")).not.toHaveAttribute("data-tour-highlight", "");
    await next.click();
    await expectStep(page, "6 of 6", "Continue on another device", "Done");
    await expect(page.locator("#progress-tools")).toHaveJSProperty("open", true);
    await expect(page.locator("#tour-devices")).toHaveText(
      "Copy your private resume link here or at the top of the page and open it on another device. Settings also lets you adjust review timing and back up your progress."
    );
    await page.locator("#tour-back").click();
    await expectStep(page, "5 of 6", "Return to parked cards", "Show Devices");
    await next.click();

    // Done returns to the untouched study queue.
    await next.click();
    await expect(tour).toBeHidden();
    await expect(page.locator("#question-view")).toBeVisible();
    await expect(page.locator('[data-mode="practice"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#progress-tools")).toHaveJSProperty("open", false);
    await expect(page.locator("#question-title")).toBeFocused();

    await reloadApp(page);
    await expect(tour).toBeHidden();
    await expect(page.locator("#question-view")).toBeVisible();
  });
});

test("quick tour reopens from Settings, answers by keyboard and closes with Escape", async ({ page }) => {
  await openApp(page);
  const tour = page.locator("#quick-tour");
  await expect(tour).toBeHidden();

  await openDevices(page);
  await page.locator("#open-tour").click();
  await expect(tour).toBeVisible();
  await expectStep(page, "1 of 6", "Try a sample question", "Review options");
  const key = await tour
    .getByRole("button", { name: "Revenue Streams", exact: true })
    .locator(".choice-letter")
    .textContent();
  await page.keyboard.press(requireValue(key, "tour answer keyboard key"));
  await expect(page.locator("#tour-score")).toHaveText("Correct. Revenue Streams captures how the business gets paid.");

  await page.keyboard.press("Escape");
  await expect(tour).toBeHidden();
  await expect(page.locator("#open-tour")).toBeFocused();
  await expect(page.locator('[data-mode="settings"]')).toHaveAttribute("aria-pressed", "true");
});
