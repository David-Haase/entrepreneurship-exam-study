import { randomBytes } from "node:crypto";
import { chromium, type Browser, type Page } from "@playwright/test";
import { currentBank, currentProgressVersion, decodeProgressDocument } from "../../src/shared/progress.ts";
import { expect, openApp, prepareContext, setFilter, switchMode } from "./fixtures.ts";

const site = "entrepreneurship-exam-study.netlify.app";

function releaseTarget(id: string | undefined, phase: string | undefined) {
  if (!id || !/^[0-9a-f]{24}$/u.test(id) || (phase !== "draft" && phase !== "live")) {
    throw new Error("Provide the approved Netlify deploy ID and the draft or live phase.");
  }
  const draft = new URL(`https://${id}--${site}/`);
  return { draft, target: phase === "draft" ? draft : new URL(`https://${site}/`), phase };
}

const fetchOptions = () => ({ redirect: "error", signal: AbortSignal.timeout(8000) }) as const;

async function appHtml(origin: URL): Promise<string> {
  const response = await fetch(origin, fetchOptions());
  if (!response.ok) throw new Error(`The app returned HTTP ${String(response.status)}.`);
  return response.text();
}

async function readProfile(api: URL, key: string) {
  const response = await fetch(api, { ...fetchOptions(), headers: { Authorization: `Bearer ${key}` } });
  if (!response.ok) throw new Error(`The progress API returned HTTP ${String(response.status)}.`);
  const body: unknown = await response.json();
  const decoded = decodeProgressDocument(body);
  if (!decoded.ok) throw new Error("The progress API returned an invalid document.");
  return decoded.value;
}

async function withProfile<T>(browser: Browser, origin: URL, key: string, exercise: (page: Page) => Promise<T>) {
  const context = await browser.newContext({ locale: "en-GB", timezoneId: "Europe/Berlin", serviceWorkers: "block" });
  try {
    await prepareContext(context);
    await context.route("**/*", async route => {
      const request = route.request();
      if (new URL(request.url()).origin !== origin.origin) return route.abort();
      const response = await route.fetch({ maxRedirects: 0, timeout: 8000 });
      if (response.status() >= 300 && response.status() < 400) return route.abort();
      return route.fulfill({ response });
    });
    const url = new URL(origin);
    url.hash = new URLSearchParams({ pair: key }).toString();
    const page = await context.newPage();
    await openApp(page, url.href);
    return await exercise(page);
  } finally {
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
  }
}

async function saveAndRestore(browser: Browser, origin: URL, api: URL, key: string) {
  const stem = await withProfile(browser, origin, key, async page => {
    await setFilter(page, "origin", "generated");
    const question = page.locator("#question-title");
    await expect(question).not.toBeEmpty();
    const stem = await question.innerText();
    await page.locator("#choices button[data-answer]").first().click();
    await expect(page.locator("#feedback")).toBeVisible();
    await switchMode(page, "settings");
    await page.getByLabel("Theme", { exact: true }).selectOption("dark");
    await expect
      .poll(async () => {
        const { records, preferences } = await readProfile(api, key);
        const results = Object.values(records).map(entry => entry.record.lastResult);
        return {
          answered: results.length === 1 && ["correct", "incorrect"].some(value => value === results[0]),
          theme: preferences?.theme?.value
        };
      })
      .toEqual({ answered: true, theme: "dark" });
    return stem;
  });

  await withProfile(browser, origin, key, async page => {
    await switchMode(page, "history");
    await expect(page.locator(".history-stem").first()).toHaveText(stem);
    await page.getByRole("button", { name: "7-day accuracy" }).click();
    const overall = page.locator("#history-accuracy");
    await expect(overall).toHaveText(/^(?:0|100)%$/);
    await expect(page.locator("#recall-recent-accuracy")).toHaveText(await overall.innerText());
    await switchMode(page, "settings");
    await expect(page.getByLabel("Theme", { exact: true })).toHaveValue("dark");
  });
}

async function smoke(id: string | undefined, requestedPhase: string | undefined, key: string) {
  const { draft, target, phase } = releaseTarget(id, requestedPhase);
  const candidateHtml = await appHtml(draft);
  if (phase === "live" && (await appHtml(target)) !== candidateHtml) {
    throw new Error("The public app does not match the approved deploy's HTML.");
  }

  const api = new URL("/api/progress", target);
  api.search = new URLSearchParams({
    bank: currentBank.id,
    bankRevision: currentBank.revision,
    progressVersion: currentProgressVersion
  }).toString();
  const anonymous = await fetch(api, fetchOptions());
  if (anonymous.status !== 401) throw new Error("The progress API did not reject an unauthenticated request.");
  if ((await readProfile(api, key)).revision !== 0) throw new Error("The disposable profile is already in use.");

  const browser = await chromium.launch();
  try {
    await saveAndRestore(browser, target, api, key);
    console.log(`Verified ${phase} deploy ${String(id)}. The answer and Theme restored in a fresh browser.`);
  } finally {
    await browser.close();
  }
}

const [id, phase] = process.argv.slice(2);
const key = randomBytes(32).toString("hex");
try {
  await smoke(id, phase, key);
} catch (error) {
  console.error(error instanceof Error ? error.message.replaceAll(key, "[disposable key]") : "Release smoke failed.");
  process.exitCode = 1;
}
