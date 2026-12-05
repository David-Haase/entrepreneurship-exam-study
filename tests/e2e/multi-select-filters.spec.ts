import { expect, expectNoHorizontalOverflow, modeButton, openApp, test, type Page } from "./fixtures.ts";

const boxOf = (page: Page, selector: string) =>
  page.locator(selector).evaluate(element => {
    const { left, right, top, height } = element.getBoundingClientRect();
    return { left, right, top, height };
  });

test("a filter menu floats over the page and closes when dismissed or the panel collapses", async ({ page }) => {
  await openApp(page);
  const menu = page.locator("#lecture-filter");
  const options = menu.locator(".filter-options");
  const heightBefore = await page.locator("#filter-panel").evaluate(panel => panel.getBoundingClientRect().height);

  await menu.locator("summary").click();
  await expect(options).toBeVisible();
  const heightOpen = await page.locator("#filter-panel").evaluate(panel => panel.getBoundingClientRect().height);
  expect(heightOpen).toBe(heightBefore);

  await page.keyboard.press("Escape");
  await expect(options).toBeHidden();
  await expect(menu.locator("summary")).toBeFocused();

  await menu.locator("summary").click();
  await expect(options).toBeVisible();
  await page.locator("#question-title").click();
  await expect(options).toBeHidden();

  await menu.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(options).toBeVisible();
  await modeButton(page, "history").focus();
  await expect(options).toBeHidden();

  await menu.locator("summary").click();
  await expect(options).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("#filter-panel")).toHaveJSProperty("open", false);
  await expect(menu).toHaveJSProperty("open", false);
});

test("filter menus keep their name and value on one row and fit the screen on a phone @mobile", async ({ page }) => {
  await openApp(page);
  await page.locator("#filter-summary").click();
  for (const filter of ["lecture", "origin", "paper"] as const) {
    const name = await boxOf(page, `#${filter}-filter .filter-name`);
    const value = await boxOf(page, `#${filter}-filter .filter-value`);
    expect(value.left).toBeGreaterThan(name.right);
    expect(Math.abs(value.top - name.top)).toBeLessThan(name.height);
    await expect(page.locator(`#${filter}-filter summary`)).toHaveCSS("list-style-type", "none");
  }
  await page.locator("#origin-filter summary").click();
  await expect(page.locator("#origin-filter .filter-options")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
