import {
  expect,
  expectNoHorizontalOverflow,
  openApp,
  savedPreference,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

const html = (page: Page) => page.locator("html");

test("the Theme setting follows the device, shares an override between tabs, and survives a reload", async ({
  page
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openApp(page);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await switchMode(page, "settings");

  const second = await page.context().newPage();
  await second.emulateMedia({ colorScheme: "dark" });
  await openApp(second);
  const theme = page.getByLabel("Theme", { exact: true });
  await theme.selectOption("light");
  await expect(html(second)).toHaveAttribute("data-theme", "light");

  await page.reload();
  await expect(theme).toHaveValue("light");
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await theme.selectOption("system");
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await second.close();
});

test("the saved theme is applied even when the app script is blocked", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openApp(page);
  await switchMode(page, "settings");
  await page.getByLabel("Theme", { exact: true }).selectOption("dark");

  await expect.poll(() => savedPreference(page, "theme")).toBe("dark");

  let blockedAppScripts = 0;
  await page.route(
    url => /\/static\/.+\.js$|\/main\.ts$/.test(url.pathname),
    async route => {
      blockedAppScripts += 1;
      await route.abort();
    }
  );
  await page.reload();
  expect(blockedAppScripts).toBeGreaterThan(0);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
});

test("the header button switches the theme by keyboard and can restore the device setting", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openApp(page);
  const button = page.getByRole("button", { name: "Switch to dark theme" });
  await button.press("Enter");
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => savedPreference(page, "theme")).toBe("dark");

  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await expect.poll(() => savedPreference(page, "theme")).toBe("system");
});

test("the theme button fits beside the title on a phone @mobile", async ({ page }) => {
  await openApp(page);
  const title = await page.locator("#bank-title").boundingBox();
  const toggle = await page.locator("#theme-toggle").boundingBox();
  const caption = await page.locator("#exam-date-caption").boundingBox();
  if (!title || !toggle || !caption) throw new Error("header elements are not rendered");
  expect(toggle.y).toBeLessThan(title.y + title.height);
  expect(toggle.y + toggle.height).toBeLessThanOrEqual(caption.y + caption.height);
  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 600, height: 844 });
  const resume = page.getByRole("button", { name: "Copy resume link" });
  await expect(resume).toBeVisible();
  const resumeRight = await resume.evaluate(button => button.getBoundingClientRect().right);
  const themeLeft = await page.locator("#theme-toggle").evaluate(button => button.getBoundingClientRect().left);
  expect(resumeRight).toBeLessThanOrEqual(themeLeft);
});
