import {
  KEYS,
  answer,
  expect,
  expectSnapshot,
  openApp,
  reloadApp,
  savedProgress,
  setFilter,
  switchMode,
  test
} from "./fixtures.ts";

test("review schedule settings persist after reload and set the next due date", async ({ page }) => {
  await openApp(page);
  await switchMode(page, "settings");
  const mode = page.locator("#review-mode");
  const days = page.locator("#review-days");
  const retries = page.locator("#same-session-retries");
  const intervals = page.locator("#review-intervals");
  await expect(mode).toHaveValue("growing");
  await expect(days).toHaveValue("21");
  await expect(retries).toBeChecked();
  await expect(page.locator("#review-days-label")).toHaveText("Maximum interval (days)");
  await expect(intervals).toHaveText("2 → 4 → 7 → 14 → 21 days");
  await expect(page.locator("#sample-settings")).toBeVisible();
  await expectSnapshot(page, "settings-view.png");

  await mode.selectOption("fixed");
  await expect(days).toHaveValue("2");
  await expect(page.locator("#review-days-label")).toHaveText("Repeat every (days)");
  await expect(intervals).toHaveText("Repeat every 2 days after a successful review.");
  await days.fill("5");
  await expect(intervals).toHaveText("Repeat every 5 days after a successful review.");
  await retries.uncheck();
  await page.getByRole("button", { name: "Save review schedule" }).click();
  await expect(page.locator("#review-settings-status")).toHaveText("Review schedule saved.");
  await expect
    .poll(async () => (await savedProgress(page))?.reviewSettings)
    .toMatchObject({ mode: "fixed", days: 5, retry: false });

  await reloadApp(page);
  await expect(page.locator('[data-mode="settings"]')).toHaveAttribute("aria-pressed", "true");
  await expect(mode).toHaveValue("fixed");
  await expect(days).toHaveValue("5");
  await expect(retries).not.toBeChecked();
  await expect(page.locator("#review-settings-status")).toHaveText("");

  await switchMode(page, "practice");
  await setFilter(page, "origin", "generated");
  await answer(page, "correct");
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "1/1 correct (100%)", "Review 6 Dec"]);
});

test("question sources and the slide preview preference are remembered", async ({ page, isMobile }) => {
  await openApp(page);
  await switchMode(page, "settings");
  const sources = page.locator("#settings-show-sources");
  const preview = page.locator("#settings-slide-preview");
  const body = page.locator("body");
  const expectPreviewByDefault = (enabled: boolean) =>
    enabled ? expect(body).toHaveClass(/slide-preview-enabled/) : expect(body).not.toHaveClass(/slide-preview-enabled/);
  await expect(sources).not.toBeChecked();
  await expect(preview).toHaveValue("auto");
  await expectPreviewByDefault(!isMobile);

  await sources.check();
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.sources)).toBe("true");
  await preview.selectOption("false");
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.slidePreview)).toBe("false");
  await expect(body).not.toHaveClass(/slide-preview-enabled/);
  await preview.selectOption("true");
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.slidePreview)).toBe("true");
  await expect(body).toHaveClass(/slide-preview-enabled/);

  await switchMode(page, "practice");
  const toggle = page.locator("#question-meta-toggle");
  await expect(page.locator("#question-meta")).toBeVisible();
  await expect(toggle).toHaveText("Hide sources");

  await reloadApp(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#question-meta")).toBeVisible();
  await expect(body).toHaveClass(/slide-preview-enabled/);
  await toggle.click();
  await expect(page.locator("#question-meta")).toBeHidden();
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.sources)).toBe("false");

  await switchMode(page, "settings");
  await expect(sources).not.toBeChecked();
  await expect(preview).toHaveValue("true");
  await preview.selectOption("auto");
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.slidePreview)).toBeNull();
  await expectPreviewByDefault(!isMobile);
});
