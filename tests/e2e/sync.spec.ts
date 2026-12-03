import {
  KEYS,
  ORIGIN,
  answer,
  copiedText,
  currentCard,
  deviceKey,
  expect,
  expectProgressRequest,
  expectSnapshot,
  isProgressCall,
  localStorageKeys,
  nextQuestion,
  openApp,
  openDevices,
  openInNewBrowser,
  progressKey,
  reloadApp,
  reloadedBy,
  requireValue,
  savedProgress,
  serverProgress,
  setFilter,
  studyData,
  stubClipboard,
  switchMode,
  test,
  type Page,
  type Request
} from "./fixtures.ts";

/** Answer one card correctly and park the next one. */
async function answerAndPark(page: Page) {
  await setFilter(page, "origin", "generated");
  const answered = await answer(page, "correct");
  await nextQuestion(page);
  const parked = await currentCard(page);
  await page.locator("#park-question").click();
  await expect(page.locator("#parked-count")).toHaveText("1");
  return { answered, parked };
}

test("progress, queue position and option order survive a reload", async ({ page }) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);
  const { answered, parked } = await answerAndPark(page);
  const upcoming = await currentCard(page);
  const optionOrder = () =>
    page
      .locator("#choices button[data-answer]")
      .evaluateAll(buttons => buttons.map(button => (button as HTMLElement).dataset.answer));
  const order = await optionOrder();
  await expect
    .poll(async () => (await savedProgress(page))?.records)
    .toMatchObject({
      [answered.id]: { lastResult: "correct", firstSeen: "2026-12-01", due: "2026-12-03" },
      [parked.id]: { parked: true }
    });

  await reloadApp(page);
  expect((await currentCard(page)).id).toBe(upcoming.id);
  expect(await optionOrder()).toEqual(order);
  await expect(page.locator("#origin-filter")).toHaveValue("generated");
  await expect(page.locator("#questions-done")).toHaveText(`2/${String(total)}`);
  await expect(page.locator("#parked-count")).toHaveText("1");

  const keys = await localStorageKeys(page);
  expect(keys.every(key => key.startsWith("tum-entrepreneurship-"))).toBe(true);
  expect(keys).toEqual(expect.arrayContaining([KEYS.device, KEYS.tour, await progressKey(page)]));
  expect(await deviceKey(page)).toMatch(/^[0-9a-f]{64}$/);
});

test("sync sends versioned, authorised requests: GET on load, then GET and PUT after a change", async ({
  page,
  request
}) => {
  const calls: Request[] = [];
  page.on("request", call => {
    if (isProgressCall(call.url())) calls.push(call);
  });
  await openApp(page);
  const key = await deviceKey(page);
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  // A fresh profile has nothing to upload, so loading only reads.
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every(call => call.method() === "GET")).toBe(true);
  await expectProgressRequest(requireValue(calls[0], "initial progress request"), key, "GET");

  const upload = page.waitForRequest(call => isProgressCall(call.url()) && call.method() === "PUT");
  await setFilter(page, "origin", "generated");
  const card = await answer(page, "correct");
  const put = await upload;
  await expectProgressRequest(put, key, "PUT");
  const putIndex = calls.indexOf(put);
  expect(calls.slice(putIndex - 1, putIndex + 1).map(call => call.method())).toEqual(["GET", "PUT"]);

  await expect
    .poll(async () => (await serverProgress(request, key)).records[card.id])
    .toMatchObject({
      signature: expect.any(String),
      record: { lastResult: "correct", recallAttempts: 1, recallCorrect: 1, firstSeen: "2026-12-01", due: "2026-12-03" }
    });
  await expect(page.locator("#sync-status")).toHaveText("Progress synced.");
  const remote = await serverProgress(request, key);
  expect(remote.revision).toBe(1);
  expect(Object.keys(remote.records)).toEqual([card.id]);
  expect(calls.filter(call => call.method() === "PUT")).toHaveLength(1);
});

test("Copy resume link puts the private link on the clipboard", async ({ page }) => {
  await stubClipboard(page, "accept");
  await openApp(page);
  const button = page.locator("#copy-resume");
  await expect(button).toHaveText("Copy resume link");
  await button.click();
  await expect(button).toHaveText("Resume link copied");
  await expect(page.locator("#announcement")).toHaveText("Resume link copied. Keep it private.");
  expect(await copiedText(page)).toBe(`${ORIGIN}/#pair=${await deviceKey(page)}`);
  await expect(button).toHaveText("Copy resume link");
});

test("a blocked clipboard shows the resume link in the device panel instead", async ({ page }) => {
  await stubClipboard(page, "reject");
  await openApp(page);
  await page.locator("#copy-resume").click();
  await expect(page.locator('[data-mode="settings"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#progress-tools")).toHaveJSProperty("open", true);
  await expect(page.locator("#pair-panel")).toBeVisible();
  await expect(page.locator("#pair-url")).toHaveValue(`${ORIGIN}/#pair=${await deviceKey(page)}`);
  await expect(page.locator("#pair-url")).toBeFocused();
  await expect(page.locator("#copy-resume")).toHaveText("Copy resume link");
  await expectSnapshot(page, "resume-link-fallback.png");
});

test("the resume link restores answered and parked cards in a new browser", async ({ page, browser, request }) => {
  const total = (await studyData()).bank.questions.length;
  await stubClipboard(page, "accept");
  await openApp(page);
  const { answered, parked } = await answerAndPark(page);
  const key = await deviceKey(page);
  await expect
    .poll(async () => (await serverProgress(request, key)).records)
    .toMatchObject({ [answered.id]: { record: { lastResult: "correct" } }, [parked.id]: { record: { parked: true } } });

  await page.locator("#copy-resume").click();
  const link = await copiedText(page);
  expect(link).toBe(`${ORIGIN}/#pair=${key}`);

  const other = await openInNewBrowser(browser, link);
  try {
    const second = other.page;
    await expect(second).toHaveURL(`${ORIGIN}/`);
    expect(await deviceKey(second)).toBe(key);
    await expect(second.locator("#questions-done")).toHaveText(`2/${String(total)}`);
    await expect(second.locator("#parked-count")).toHaveText("1");
    await expect(second.locator("#daily-plan-detail")).toHaveText(
      `2 of ${String(total)} questions done (correct, known, or parked). 1 of 1 recall attempts correct (100%).`
    );
    await switchMode(second, "history");
    await expect(second.locator("#history-seen")).toHaveText(`1 / ${String(total)}`);
    await expect(second.locator(`[data-history-question="${answered.id}"] .history-meta`).first()).toHaveText(
      "Generated practice question · Correct"
    );
    await switchMode(second, "parked");
    await expect(second.locator("#parked-list .history-stem")).toHaveText([parked.stem]);
  } finally {
    await other.context.close();
  }
});

test("Start fresh issues a new device key and starts at zero", async ({ page, request }) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const card = await answer(page, "correct");
  const oldKey = await deviceKey(page);
  await expect.poll(async () => Object.keys((await serverProgress(request, oldKey)).records)).toEqual([card.id]);

  await openDevices(page);
  const dialog = page.locator("#reset-dialog");
  await page.locator("#open-reset").click();
  await expect(dialog).toBeVisible();
  await expect(page.locator("#old-resume-link")).toHaveValue(`${ORIGIN}/#pair=${oldKey}`);
  await expectSnapshot(page, "reset-dialog.png", { fullPage: false });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(await deviceKey(page)).toBe(oldKey);

  await page.locator("#open-reset").click();
  await reloadedBy(page, () => page.locator("#confirm-reset").click());
  const newKey = await deviceKey(page);
  expect(newKey).toMatch(/^[0-9a-f]{64}$/);
  expect(newKey).not.toBe(oldKey);
  await expect(page.locator("#questions-done")).toHaveText(`0/${String(total)}`);
  expect((await serverProgress(request, newKey)).records).toEqual({});
  expect(Object.keys((await serverProgress(request, oldKey)).records)).toEqual([card.id]);
});
