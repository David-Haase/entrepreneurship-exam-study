import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
import { currentBank, currentProgressVersion } from "../../src/shared/progress.ts";
import { prepareContext, setFilter, switchMode } from "../../tests/e2e/fixtures.ts";

const [mode] = process.argv.slice(2);
const pair = process.env.STUDY_SMOKE_PAIR ?? "";
const origin = new URL(process.env.STUDY_SMOKE_ORIGIN ?? "");
const siteHost = "entrepreneurship-exam-study.netlify.app";
const expectedHost = mode === "draft" ? /^[0-9a-f]{24}--entrepreneurship-exam-study\.netlify\.app$/ : null;
if (
  !["draft", "live"].includes(mode) ||
  !/^[0-9a-f]{64}$/.test(pair) ||
  origin.protocol !== "https:" ||
  origin.username ||
  origin.password ||
  origin.port ||
  (expectedHost ? !expectedHost.test(origin.hostname) : origin.hostname !== siteHost)
) {
  throw new Error("Provide the approved study-app URL and a disposable profile key.");
}

const progressUrl = new URL("/api/progress", origin);
progressUrl.search = new URLSearchParams({
  bank: currentBank.id,
  bankRevision: currentBank.revision,
  progressVersion: currentProgressVersion
}).toString();

async function readProfile() {
  const response = await fetch(progressUrl, {
    headers: { Authorization: `Bearer ${pair}` },
    redirect: "error",
    signal: AbortSignal.timeout(8000)
  });
  return response.ok ? response.json() : null;
}

async function waitForRelease() {
  const deadline = Date.now() + 8 * 60_000;
  do {
    const saved = await readProfile().catch(() => null);
    if (saved && currentProgressVersion === "10") return saved;
    await delay(5000);
  } while (Date.now() < deadline);
  throw new Error("The release never accepted the disposable profile.");
}

async function openProfile(browser) {
  const landing = await fetch(new URL("/", origin), { redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!landing.ok) throw new Error("Cannot open the exact study app origin.");
  const context = await browser.newContext({ locale: "en-GB", timezoneId: "Europe/Berlin" });
  await prepareContext(context);
  await context.route("**/*", route => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin.origin || request.redirectedFrom()) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  const url = new URL("/", origin);
  url.hash = new URLSearchParams({ pair }).toString();
  await page.goto(url.href);
  await expect(page.locator("#copy-resume")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#sync-status")).toHaveText("Progress synced.");
  return page;
}

async function saveAnswerAndPreference(browser) {
  const page = await openProfile(browser);
  try {
    await setFilter(page, "origin", "generated");
    await page.locator("#choices button").first().click();
    await expect(page.locator("#feedback")).toBeVisible();
    await switchMode(page, "settings");
    await page.getByLabel("Include historical exam questions").check();
    await expect.poll(readProfile, { timeout: 20_000 }).toMatchObject({
      preferences: { includeHistorical: { value: true } }
    });
    const saved = await readProfile();
    if (Object.keys(saved.records).length !== 1) throw new Error("Expected one saved answer on the draft.");
  } finally {
    await page.context().close();
  }
}

async function expectRestored(browser) {
  const page = await openProfile(browser);
  try {
    const saved = await readProfile();
    const [question] = Object.keys(saved.records);
    if (!question || !/^[\w.-]+$/.test(question)) throw new Error("Expected one saved question.");
    await switchMode(page, "history");
    await expect(page.locator(`[data-history-question="${question}"]`).first()).toBeVisible();
    await switchMode(page, "settings");
    await expect(page.getByLabel("Include historical exam questions")).toBeChecked();
  } finally {
    await page.context().close();
  }
}

const starting = await waitForRelease();
if (mode === "draft" && starting.revision !== 0) throw new Error("The disposable draft profile already contains progress.");

const browser = await chromium.launch();
try {
  if (mode === "draft") await saveAnswerAndPreference(browser);
  await expectRestored(browser);
  console.log(`Verified ${mode} progress and historical-question preference in a fresh browser context.`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message.replaceAll(pair, "[disposable key]").replaceAll(origin.origin, "[reviewed deploy]"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
