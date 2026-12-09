import type { APIRequestContext } from "@playwright/test";
import {
  ORIGIN,
  answer,
  copiedText,
  currentCard,
  deviceKey,
  expect,
  expectProgressRequest,
  isProgressCall,
  localStorageKeys,
  modeButton,
  nextQuestion,
  openApp,
  openDevices,
  openInNewBrowser,
  progressKey,
  preferencesKey,
  reloadedBy,
  requireValue,
  serverProgress,
  sessionStorageKeys,
  setFilter,
  stubClipboard,
  studyData,
  switchMode,
  test,
  type Page,
  type Request
} from "./fixtures.ts";

async function answerParkAndConfigureSettings(page: Page) {
  await setFilter(page, "origin", "generated");
  const answered = await answer(page, "correct");
  await nextQuestion(page);
  const parked = await currentCard(page);
  await page.getByRole("button", { name: "Park for later" }).click();
  await expect(page.locator("#parked-count")).toHaveText("1");

  await switchMode(page, "settings");
  await page.getByLabel("After a correct answer").selectOption("fixed");
  await page.locator("#review-days").fill("5");
  await page.getByRole("button", { name: "Save review schedule" }).click();
  await expect(page.locator("#review-settings-status")).toHaveText("Review schedule saved.");
  await page.getByLabel("Start with sample").selectOption("3");
  await page.getByLabel("Rotate question samples").uncheck();
  await page.getByLabel("Include historical exam questions").check();
  await page.getByLabel("Hide lecture questions").check();
  await page.getByLabel("Theme", { exact: true }).selectOption("dark");
  await expect(page.locator("#sync-status")).toHaveText("Progress synced.");
  return { answered, parked };
}

async function expectRestoredBrowser(
  page: Page,
  key: string,
  expected: { answeredId: string; parkedStem: string; total: number }
) {
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(await deviceKey(page)).toBe(key);
  await expect(page.locator("#questions-done")).toHaveText(`2/${String(expected.total)}`);
  await expect(page.locator("#parked-count")).toHaveText("1");

  await switchMode(page, "history");
  await expect(page.locator(`[data-history-question="${expected.answeredId}"] .history-meta`).first()).toHaveText(
    "Generated practice question · Correct"
  );
  await switchMode(page, "parked");
  await expect(page.locator("#parked-list .history-stem")).toHaveText([expected.parkedStem]);
  await switchMode(page, "settings");
  await expect(page.getByLabel("After a correct answer")).toHaveValue("fixed");
  await expect(page.locator("#review-days")).toHaveValue("5");
  await expect(page.getByLabel("Rotate question samples")).not.toBeChecked();
  await expect(page.getByLabel("Start with sample")).toHaveValue("3");
  await expect(page.getByLabel("Start with sample")).toBeDisabled();
  await expect(page.getByLabel("Include historical exam questions")).toBeChecked();
  await expect(page.getByLabel("Hide lecture questions")).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
}

async function expectSyncedServerState(
  request: APIRequestContext,
  key: string,
  ids: { answeredId: string; parkedId: string }
) {
  await expect
    .poll(async () => serverProgress(request, key))
    .toMatchObject({
      records: {
        [ids.answeredId]: { signature: expect.any(String), record: { lastResult: "correct", due: "2026-12-03" } },
        [ids.parkedId]: { record: { parked: true } }
      },
      reviewSettings: { mode: "fixed", days: 5, retry: true },
      sampling: { sampling: { enabled: false }, examSamples: { enabled: true }, startSample: { number: 3 } },
      preferences: {
        includeHistorical: { value: true },
        excludeLectureQuestions: { value: true },
        theme: { value: "dark" }
      }
    });
}

test("authorized sync restores records and settings in another browser", async ({ page, browser, request }) => {
  const { bank, course } = await studyData();
  const total = bank.questions.filter(
    question => question.kind !== "lecture" && !course.optionalPapers?.includes(question.paper ?? "")
  ).length;
  const calls: Request[] = [];
  page.on("request", call => {
    if (isProgressCall(call.url())) calls.push(call);
  });
  await stubClipboard(page, "accept");
  await openApp(page);
  const key = await deviceKey(page);
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(calls).toHaveLength(1);
  await expectProgressRequest(requireValue(calls[0], "initial GET"), key, "GET");

  const { answered, parked } = await answerParkAndConfigureSettings(page);
  const firstPut = requireValue(
    calls.find(call => call.method() === "PUT"),
    "progress PUT"
  );
  await expectProgressRequest(firstPut, key, "PUT");
  await expectSyncedServerState(request, key, { answeredId: answered.id, parkedId: parked.id });

  await page.locator("#copy-resume").click();
  const link = await copiedText(page);
  expect(link).toBe(`${ORIGIN}/#pair=${key}`);

  const other = await openInNewBrowser(browser, link);
  try {
    await expectRestoredBrowser(other.page, key, { answeredId: answered.id, parkedStem: parked.stem, total });
  } finally {
    await other.context.close();
  }
});

test("Copy resume link copies to the clipboard and falls back to Devices when blocked", async ({ page }) => {
  await stubClipboard(page, "accept");
  await openApp(page);
  const button = page.locator("#copy-resume");
  await button.click();
  await expect(button).toHaveText("Resume link copied");
  await expect(page.locator("#announcement")).toHaveText("Resume link copied. Keep it private.");
  expect(await copiedText(page)).toBe(`${ORIGIN}/#pair=${await deviceKey(page)}`);
  await expect(button).toHaveText("Copy resume link");

  const blocked = await page.context().newPage();
  try {
    await stubClipboard(blocked, "reject");
    await openApp(blocked);
    await blocked.locator("#copy-resume").click();
    await expect(modeButton(blocked, "settings")).toHaveAttribute("aria-pressed", "true");
    await expect(blocked.locator("#progress-tools")).toHaveJSProperty("open", true);
    await expect(blocked.locator("#pair-panel")).toBeVisible();
    await expect(blocked.locator("#pair-url")).toHaveValue(`${ORIGIN}/#pair=${await deviceKey(blocked)}`);
    await expect(blocked.locator("#pair-url")).toBeFocused();
  } finally {
    await blocked.close();
  }
});

async function confirmStartFreshDialog(page: Page, oldKey: string) {
  await openDevices(page);
  const dialog = page.locator("#reset-dialog");
  await page.getByRole("button", { name: "Start fresh" }).click();
  await expect(dialog).toBeVisible();
  await expect(page.locator("#old-resume-link")).toHaveValue(`${ORIGIN}/#pair=${oldKey}`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(await deviceKey(page)).toBe(oldKey);

  await page.getByRole("button", { name: "Start fresh" }).click();
  await reloadedBy(page, () => page.getByRole("button", { name: "Start at zero" }).click());
}

test("Start fresh clears all app localStorage and sessionStorage keys and issues a new device key", async ({
  page,
  request
}) => {
  const total = (await studyData()).defaultQuestionCount;
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const card = await answer(page, "correct");
  await page.getByRole("button", { name: "Show sources" }).click();
  const oldKey = await deviceKey(page);
  const oldProfileKey = await progressKey(page);
  const oldPreferencesKey = await preferencesKey(page);
  await expect.poll(async () => Object.keys((await serverProgress(request, oldKey)).records)).toEqual([card.id]);
  await expect.poll(() => localStorageKeys(page)).toEqual(expect.arrayContaining([oldPreferencesKey, oldProfileKey]));
  expect(await sessionStorageKeys(page)).toContain(oldProfileKey);

  await confirmStartFreshDialog(page, oldKey);
  const newKey = await deviceKey(page);
  expect(newKey).toMatch(/^[0-9a-f]{64}$/);
  expect(newKey).not.toBe(oldKey);
  await expect(page.locator("#questions-done")).toHaveText(`0/${String(total)}`);
  expect(await localStorageKeys(page)).not.toContain(oldProfileKey);
  expect(await localStorageKeys(page)).not.toContain(oldPreferencesKey);
  expect(await sessionStorageKeys(page)).not.toContain(oldProfileKey);
  expect((await serverProgress(request, newKey)).records).toEqual({});
  expect(Object.keys((await serverProgress(request, oldKey)).records)).toEqual([card.id]);
});
