import type { Locator } from "@playwright/test";
import { expect, openApp, switchMode, test, type Page } from "./fixtures.ts";
import { KEYS } from "./storage-helpers.ts";

type Choice = "system" | "light" | "dark";

const html = (page: Page) => page.locator("html");
const savedTheme = (page: Page) => page.evaluate(key => localStorage.getItem(key), KEYS.theme);

async function chooseTheme(page: Page, choice: Choice) {
  await switchMode(page, "settings");
  await page.getByLabel("Theme", { exact: true }).selectOption(choice);
}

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
  expect(await savedTheme(page)).toBe("light");

  await page.reload();
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  await switchMode(page, "settings");
  await expect(page.getByLabel("Theme", { exact: true })).toHaveValue("light");

  await chooseTheme(page, "system");
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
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
  await second.close();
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
