import {
  KEYS,
  expect,
  modeButton,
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

async function walkSampleAndReviewSteps(page: Page) {
  const tour = page.locator("#quick-tour");
  await expectStep(page, "1 of 6", "Try a sample question", "Review options");
  await expect(page.locator("#tour-back")).toBeHidden();
  await tour.getByRole("button", { name: "Channels", exact: true }).click();
  await expect(page.locator("#tour-score")).toHaveText(
    "The answer is Revenue Streams. The other blocks describe who you serve, how you reach them, or what you need."
  );
  await expect(tour.getByRole("button", { name: "Revenue Streams", exact: true })).toHaveClass(/choice-correct/);
  await expect(tour.getByRole("button", { name: "Channels", exact: true })).toHaveClass(/choice-incorrect/);

  await tour.getByRole("button", { name: "Review options" }).click();
  await expectStep(page, "2 of 6", "Choose what comes back", "Show sampling");
  await tour.getByRole("button", { name: "Review again" }).click();
  await expect(page.locator("#tour-review-note")).toContainText("Sample queued.");
  await tour.getByRole("button", { name: "Park for later" }).click();
  await expect(page.locator("#tour-review-note")).toContainText("Sample parked.");
  await page.getByRole("button", { name: "Try expanding a slide" }).click();
  await expect(page.locator("#slide-viewer")).toBeVisible();
  await expect(page.locator("#slide-viewer-pdf")).toHaveAttribute("href", "slides/L4.pdf#page=11");
  await expect(page.locator("#slide-viewer-image")).toHaveAttribute("src", "slide-previews/L4-11.webp");
  await page.getByRole("button", { name: "Close slide" }).click();
  await expect(page.locator("#slide-viewer")).toBeHidden();
}

async function walkWalkthroughSteps(page: Page) {
  const { bank, variants } = await studyData();
  const example = requireValue(
    bank.questions.find(question => question.id === "W23-27"),
    "tour example question"
  );
  const samples = requireValue(variants["W23-27"], "tour scenario samples");
  const next = page.locator("#tour-next");

  await next.click();
  await expectStep(page, "3 of 6", "See how samples rotate", "Show Progress");
  await expect(page.locator("#sample-settings")).toHaveAttribute("data-tour-highlight", "");
  await expect(page.locator("#tour-sample-status")).toHaveText("Sample 1/3");
  await expect(page.locator("#tour-sample-stem")).toHaveText(example.stem);
  await page.getByRole("button", { name: "Next sample" }).click();
  await expect(page.locator("#tour-sample-status")).toHaveText("Practice sample 2/3");
  await expect(page.locator("#tour-sample-stem")).toHaveText(requireValue(samples[0], "sample 2").stem);
  await expect(page.locator("#tour-exam-wording")).toHaveText("Modified");

  await next.click();
  await expectStep(page, "4 of 6", "Find your progress", "Show Parked");
  await expect(page.locator("#history-title")).toHaveAttribute("data-tour-highlight", "");
  await next.click();
  await expectStep(page, "5 of 6", "Return to parked cards", "Show Devices");
  await next.click();
  await expectStep(page, "6 of 6", "Continue on another device", "Done");
  await expect(page.locator("#progress-tools")).toHaveJSProperty("open", true);
  await page.getByRole("button", { name: "Back" }).click();
  await expectStep(page, "5 of 6", "Return to parked cards", "Show Devices");
  await next.click();
  await next.click();
}

test.describe("first run", () => {
  test.use({ tourSeen: false });

  test("quick tour opens once, walks through all steps and stays closed after reload", async ({ page }) => {
    const tour = page.locator("#quick-tour");
    await openApp(page);
    await expect(tour).toBeVisible();
    expect(await page.evaluate(key => localStorage.getItem(key), KEYS.tour)).toBe("seen");

    await walkSampleAndReviewSteps(page);
    await walkWalkthroughSteps(page);

    await expect(tour).toBeHidden();
    await expect(modeButton(page, "practice")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#progress-tools")).toHaveJSProperty("open", false);
    await expect(page.locator("#question-title")).toBeFocused();

    await reloadApp(page);
    await expect(tour).toBeHidden();
    await expect(page.locator("#question-view")).toBeVisible();
  });
});

test("quick tour reopens from Settings, handles keyboard and Escape, and respects shortcuts off", async ({ page }) => {
  await openApp(page);
  const tour = page.locator("#quick-tour");
  await expect(tour).toBeHidden();

  await openDevices(page);
  await page.getByRole("button", { name: "Quick tour" }).click();
  await expect(tour).toBeVisible();
  const key = await tour
    .getByRole("button", { name: "Revenue Streams", exact: true })
    .locator(".choice-letter")
    .textContent();
  await page.keyboard.press(requireValue(key, "tour shortcut key"));
  await expect(page.locator("#tour-score")).toHaveText("Correct. Revenue Streams captures how the business gets paid.");
  await page.keyboard.press("Escape");
  await expect(tour).toBeHidden();
  await expect(page.locator("#open-tour")).toBeFocused();

  await page.getByLabel("Enable study keyboard shortcuts").uncheck();
  await page.getByRole("button", { name: "Quick tour" }).click();
  await expect(tour).toBeVisible();
  const shortcutsCount = await tour
    .locator("[data-tour-answer], #tour-peek")
    .evaluateAll(buttons => buttons.filter(button => button.hasAttribute("aria-keyshortcuts")).length);
  expect(shortcutsCount).toBe(0);
  await page.keyboard.press("1");
  await expect(page.locator("#tour-score")).toBeHidden();
  await page.getByRole("button", { name: "Skip tour" }).click();
  await expect(tour).toBeHidden();
});
