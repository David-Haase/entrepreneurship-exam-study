import {
  answer,
  choice,
  currentCard,
  deviceKey,
  expect,
  openApp,
  openDevices,
  progressKey,
  savedProgress,
  studyData,
  test,
  type Page
} from "./fixtures.ts";

type ProgressCall = {
  method: string;
  status: number;
  requestBody: unknown;
};

type ProgressReply = {
  status: number;
  body: unknown;
};

async function stubProgress(page: Page, respond: (method: string, body: unknown) => ProgressReply) {
  const calls: ProgressCall[] = [];
  await page.route("**/api/progress**", async route => {
    const request = route.request();
    const method = request.method();
    const requestBody = method === "PUT" ? (request.postDataJSON() as unknown) : null;
    const reply = respond(method, requestBody);
    calls.push({ method, status: reply.status, requestBody });
    await route.fulfill({
      status: reply.status,
      contentType: "application/json",
      body: JSON.stringify(reply.body)
    });
  });
  return calls;
}

async function expectCalls(calls: ProgressCall[], expected: Array<{ method: string; status: number }>) {
  await expect.poll(() => calls.map(({ method, status }) => ({ method, status }))).toEqual(expected);
}

async function expectSavedAnswer(page: Page, questionId: string) {
  const saved = await savedProgress(page);
  expect(saved).not.toBeNull();
  expect(saved?.records?.[questionId]).toMatchObject({
    lastResult: "correct",
    recallAttempts: 1,
    recallCorrect: 1,
    firstSeen: "2026-12-01",
    due: "2026-12-03"
  });
}

async function localStorageSnapshot(page: Page) {
  return page.evaluate(() =>
    Object.fromEntries(
      Object.keys(localStorage)
        .sort()
        .map(key => [key, localStorage.getItem(key)])
    )
  );
}

test("a 409 retries with a fresh GET and then syncs", async ({ page }) => {
  let gets = 0;
  let puts = 0;
  const calls = await stubProgress(page, method => {
    if (method === "GET") {
      gets += 1;
      return { status: 200, body: { revision: gets === 1 ? 0 : 1, records: {} } };
    }
    if (method === "PUT") {
      puts += 1;
      return { status: puts === 1 ? 409 : 200, body: { revision: puts } };
    }
    return { status: 500, body: {} };
  });

  await openApp(page);
  calls.length = 0;
  gets = 0;
  puts = 0;

  const card = await answer(page, "correct");
  await expectCalls(calls, [
    { method: "GET", status: 200 },
    { method: "PUT", status: 409 },
    { method: "GET", status: 200 },
    { method: "PUT", status: 200 }
  ]);
  await expect(page.locator("#sync-status")).toHaveText("Progress synced.");
  expect(calls[1]?.requestBody).toMatchObject({ revision: 0, records: { [card.id]: expect.any(Object) } });
  expect(calls[3]?.requestBody).toMatchObject({ revision: 1, records: { [card.id]: expect.any(Object) } });
  await expectSavedAnswer(page, card.id);
});

test("a 410 keeps the answered card saved on this device", async ({ page }) => {
  const calls = await stubProgress(page, method => {
    if (method === "GET") return { status: 200, body: { revision: 0, records: {} } };
    if (method === "PUT") return { status: 410, body: {} };
    return { status: 500, body: {} };
  });

  await openApp(page);
  calls.length = 0;

  const card = await answer(page, "correct");
  await expectCalls(calls, [
    { method: "GET", status: 200 },
    { method: "PUT", status: 410 }
  ]);
  await expect(page.locator("#sync-status")).toHaveText(
    "Saved on this device. Reload to sync with the updated question bank."
  );
  expect(calls[1]?.requestBody).toMatchObject({ records: { [card.id]: expect.any(Object) } });
  await expectSavedAnswer(page, card.id);
});

test("an invalid pair link clears the hash and opens the device settings", async ({ page }) => {
  const calls = await stubProgress(page, method =>
    method === "GET" ? { status: 200, body: { revision: 0, records: {} } } : { status: 500, body: {} }
  );

  await openApp(page, "/#pair=not-a-device-key");

  await expect(page).toHaveURL(`${new URL(page.url()).origin}/`);
  await expect(page.locator("#settings-view")).toBeVisible();
  await expect(page.locator('[data-mode="settings"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#progress-tools")).toHaveJSProperty("open", true);
  await expect(page.locator("#progress-status")).toHaveText("This resume link is incomplete.");
  expect(await deviceKey(page)).toMatch(/^[0-9a-f]{64}$/);
  expect(calls.map(({ method, status }) => ({ method, status }))).toEqual([{ method: "GET", status: 200 }]);
});

test("an external bank revision blocks the next local save and progress PUT", async ({ page }) => {
  const { bank } = await studyData();
  const calls = await stubProgress(page, method =>
    method === "GET" ? { status: 200, body: { revision: 0, records: {} } } : { status: 500, body: {} }
  );

  await openApp(page);
  calls.length = 0;
  const second = await page.context().newPage();
  try {
    await openApp(second);
    const key = await progressKey(page);
    const externalStoredProgress = await second.evaluate(storageKey => {
      const current = localStorage.getItem(storageKey);
      if (current === null) throw new Error("The progress key was not saved before the other tab wrote it.");
      const progress = JSON.parse(current) as Record<string, unknown>;
      progress.bankRevision = `${String(progress.bankRevision)}-external`;
      localStorage.setItem(storageKey, JSON.stringify(progress));
      return localStorage.getItem(storageKey);
    }, key);

    const blockedMessage = `${bank.title} changed in another tab. Reload this page to continue with the current question bank.`;
    await expect(page.locator("#bank-status")).toHaveText(blockedMessage);
    const storageBeforeAction = await localStorageSnapshot(page);
    expect(storageBeforeAction[key]).toBe(externalStoredProgress);

    const card = await currentCard(page);
    if (card.answer === null) throw new Error(`${card.id} has no graded options`);
    await choice(page, card.answer).click();
    await expect(page.locator("#feedback")).toBeHidden();
    await openDevices(page);

    await expect(page.locator("#bank-status")).toBeVisible();
    await expect(page.locator("#bank-status")).toHaveText(blockedMessage);
    expect(calls).toEqual([]);
    expect(await localStorageSnapshot(page)).toEqual(storageBeforeAction);
    expect(await page.evaluate(storageKey => localStorage.getItem(storageKey), key)).toBe(externalStoredProgress);
  } finally {
    await second.close();
  }
});
