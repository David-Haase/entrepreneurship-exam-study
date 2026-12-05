import type { Locator } from "@playwright/test";
import { expect, expectNoHorizontalOverflow, openApp, switchMode, test, type Page } from "./fixtures.ts";
import { KEYS } from "./storage-helpers.ts";

type Choice = "system" | "light" | "dark";

const html = (page: Page) => page.locator("html");
const savedTheme = (page: Page) => page.evaluate(key => localStorage.getItem(key), KEYS.theme);

async function chooseTheme(page: Page, choice: Choice) {
  await switchMode(page, "settings");
  await page.getByLabel("Theme", { exact: true }).selectOption(choice);
}

/** Lets a resize reach style and layout before an element is measured. */
const layoutSettled = (page: Page) =>
  page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame += 1) {
      await new Promise(requestAnimationFrame);
    }
  });

/** WCAG contrast of an element's text against the first opaque background behind it. */
const contrastOf = (target: Locator) =>
  target.evaluate(element => {
    const parse = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
    const channel = (part: number) => {
      const unit = part / 255;
      return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([red = 0, green = 0, blue = 0]: number[]) =>
      0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
    let backdrop: Element | null = element;
    while (backdrop && (parse(getComputedStyle(backdrop).backgroundColor)[3] ?? 1) === 0)
      backdrop = backdrop.parentElement;
    const [lighter = 0, darker = 0] = [
      luminance(parse(getComputedStyle(element).color)),
      luminance(parse(backdrop ? getComputedStyle(backdrop).backgroundColor : "rgb(255 255 255)"))
    ].sort((first, second) => second - first);
    return (lighter + 0.05) / (darker + 0.05);
  });

test("the page follows the device setting, live, until a theme is chosen", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openApp(page);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");

  await page.emulateMedia({ colorScheme: "light" });
  await expect(html(page)).toHaveAttribute("data-theme", "light");
});

test("the Theme setting overrides the device, survives a reload, and can return to the device setting", async ({
  page
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openApp(page);
  await chooseTheme(page, "light");
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await expect(page.locator("#theme-toggle")).toHaveAccessibleName("Switch to dark theme");
  expect(await savedTheme(page)).toBe("light");

  await page.reload();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await switchMode(page, "settings");
  await expect(page.getByLabel("Theme", { exact: true })).toHaveValue("light");

  await chooseTheme(page, "system");
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("#theme-toggle")).toHaveAccessibleName("Switch to light theme");
  expect(await savedTheme(page)).toBeNull();
});

test("the saved theme is applied before the app script runs, so the page never flashes the wrong theme", async ({
  page
}) => {
  // Each case gets its own page, so one case's init script cannot leak into the next.
  const themeBeforeApp = async (saved: Choice, device: "light" | "dark") => {
    const fresh = await page.context().newPage();
    let blockedAppScripts = 0;
    await fresh.route(
      url => /\/static\/.+\.js$|\/main\.ts$/.test(url.pathname),
      async route => {
        blockedAppScripts += 1;
        await route.abort();
      }
    );
    await fresh.emulateMedia({ colorScheme: device });
    // Pages in one browser context share localStorage, so each case sets or clears the saved theme itself.
    await fresh.addInitScript(
      ([key, value]) => {
        if (value === "system") localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      },
      [KEYS.theme, saved] as const
    );
    await fresh.goto("/", { waitUntil: "domcontentloaded" });
    const theme = await html(fresh).getAttribute("data-theme");
    await fresh.close();
    // If nothing was blocked the app script ran, and this would no longer prove the early script works alone.
    expect(blockedAppScripts).toBeGreaterThan(0);
    return theme;
  };
  expect(await themeBeforeApp("dark", "light")).toBe("dark");
  expect(await themeBeforeApp("light", "dark")).toBe("light");
  expect(await themeBeforeApp("system", "dark")).toBe("dark");
  expect(await themeBeforeApp("system", "light")).toBe("light");
});

test("a theme chosen in one tab appears in another", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openApp(page);
  const second = await page.context().newPage();
  await openApp(second);
  await expect(html(second)).toHaveAttribute("data-theme", "light");

  await chooseTheme(page, "dark");
  await expect(html(second)).toHaveAttribute("data-theme", "dark");
  await expect(second.locator("#theme-toggle")).toHaveAccessibleName("Switch to light theme");
  await second.close();
});

test("the header button flips the theme, pins it against the device, and returns to the device setting", async ({
  page
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openApp(page);
  const button = page.locator("#theme-toggle");
  await expect(button).toHaveAccessibleName("Switch to dark theme");

  // Light device: the click stores "dark" and the page goes dark.
  await button.click();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect(button).toHaveAccessibleName("Switch to light theme");
  expect(await savedTheme(page)).toBe("dark");
  await expect(page.getByLabel("Theme", { exact: true })).toHaveValue("dark");

  // The device turns dark: the saved choice now matches it, but is kept and the page stays dark.
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  expect(await savedTheme(page)).toBe("dark");
  await expect(button).toHaveAccessibleName("Switch to light theme");

  // The device turns light again: still dark, because the choice was never dropped.
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  expect(await savedTheme(page)).toBe("dark");
  await expect(button).toHaveAccessibleName("Switch to light theme");

  // The click now asks for light, which is what the device gives, so the choice is removed.
  await button.click();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  expect(await savedTheme(page)).toBeNull();
  await expect(button).toHaveAccessibleName("Switch to dark theme");
});

test("the header button shows a sun in the light theme and a moon in the dark theme and works from the keyboard", async ({
  page
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openApp(page);
  await expect(page.locator(".theme-icon-sun")).toBeVisible();
  await expect(page.locator(".theme-icon-moon")).toBeHidden();

  await page.locator("#theme-toggle").focus();
  await page.keyboard.press("Enter");
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".theme-icon-moon")).toBeVisible();
  await expect(page.locator(".theme-icon-sun")).toBeHidden();
});

test("the theme button sits in the title row on a phone and does not widen the header @mobile", async ({ page }) => {
  await openApp(page);
  const title = await page.locator("#bank-title").boundingBox();
  const toggle = await page.locator("#theme-toggle").boundingBox();
  const caption = await page.locator("#exam-date-caption").boundingBox();
  if (!title || !toggle || !caption) throw new Error("header elements are not rendered");
  expect(toggle.y).toBeLessThan(title.y + title.height);
  expect(toggle.y + toggle.height).toBeLessThanOrEqual(caption.y + caption.height);
  expect(toggle.x + toggle.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  await expectNoHorizontalOverflow(page);
});

test("the theme button never covers another header control, whatever the screen width", async ({ page }) => {
  await openApp(page);
  await expect(page.locator("#copy-resume")).toBeVisible();
  for (const width of [340, 390, 480, 560, 600, 620, 680, 740, 760, 900, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await layoutSettled(page);
    const toggle = await page.locator("#theme-toggle").boundingBox();
    if (!toggle) throw new Error("the theme button is not rendered");
    for (const other of ["#copy-resume", "#progress-link", "#exam-date-caption", "#bank-title"]) {
      const box = await page.locator(other).boundingBox();
      if (!box) throw new Error(`${other} is not rendered`);
      const overlaps =
        toggle.x < box.x + box.width - 0.5 &&
        toggle.x + toggle.width > box.x + 0.5 &&
        toggle.y < box.y + box.height - 0.5 &&
        toggle.y + toggle.height > box.y + 0.5;
      expect(overlaps, `${other} at ${String(width)}px`).toBe(false);
    }
  }
});

test("clearing the browser storage in another tab returns this tab to the device theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openApp(page);
  await chooseTheme(page, "dark");
  await expect(html(page)).toHaveAttribute("data-theme", "dark");

  const second = await page.context().newPage();
  await openApp(second);
  await second.evaluate(() => {
    localStorage.clear();
  });
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await expect(page.getByLabel("Theme", { exact: true })).toHaveValue("system");
  await second.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`text stays readable in the ${theme} theme`, async ({ page }) => {
    await page.addInitScript(
      ([key, value]) => {
        localStorage.setItem(key, value);
      },
      [KEYS.theme, theme] as const
    );
    await openApp(page);
    await expect(html(page)).toHaveAttribute("data-theme", theme);
    const readable = [
      page.locator("#question-title"),
      page.locator("#choices button[data-answer]").first(),
      page.locator("#exam-date-caption"),
      page.getByRole("link", { name: "Park for later" }).or(page.getByRole("button", { name: "Park for later" })),
      page.locator('[data-mode][aria-pressed="true"]')
    ];
    for (const element of readable) expect(await contrastOf(element)).toBeGreaterThanOrEqual(4.5);

    await switchMode(page, "settings");
    expect(await contrastOf(page.getByRole("button", { name: "Save review schedule" }))).toBeGreaterThanOrEqual(4.5);
  });
}
