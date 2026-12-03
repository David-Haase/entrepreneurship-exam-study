import {
  KEYS,
  NOW,
  ORIGIN,
  answer,
  choice,
  currentCard,
  deviceKey,
  encodeStorageId,
  expect,
  nextQuestion,
  openApp,
  openDevices,
  progressKey,
  progressSavesSettled,
  requireValue,
  savedProgress,
  setFilter,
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

test("a 409 retries with a fresh GET, keeps the other device's record and then syncs", async ({ page }) => {
  const { bank } = await studyData();
  // Yesterday's correct answer, saved by another device while this one was uploading.
  const otherRecord = {
    practiceCount: 1,
    firstSeen: "2026-11-30",
    firstSeenDay: "2026-11-30",
    syncReviewedAt: NOW.getTime() - 86_400_000,
    recallAttempts: 1,
    recallCorrect: 1,
    recallStreak: 1,
    stage: 1,
    due: "2026-12-02",
    lastReviewed: "2026-11-30",
    lastResult: "correct"
  };
  let otherDevice: Record<string, { signature: string; record: typeof otherRecord }> = {};
  let puts = 0;
  const calls = await stubProgress(page, method => {
    if (method === "GET") return { status: 200, body: { revision: puts ? 1 : 0, records: puts ? otherDevice : {} } };
    if (method === "PUT") {
      puts += 1;
      return { status: puts === 1 ? 409 : 200, body: { revision: puts } };
    }
    return { status: 500, body: {} };
  });

  await openApp(page);
  calls.length = 0;
  const signatures = requireValue((await savedProgress(page))?.questionSignatures, "stored question signatures");
  const shown = await currentCard(page);
  const other = requireValue(
    bank.questions.find(question => question.id !== shown.id && question.kind === "original"),
    "another exam question"
  );
  otherDevice = { [other.id]: { signature: requireValue(signatures[other.id], "signature"), record: otherRecord } };

  const card = await answer(page, "correct");
  await expectCalls(calls, [
    { method: "GET", status: 200 },
    { method: "PUT", status: 409 },
    { method: "GET", status: 200 },
    { method: "PUT", status: 200 }
  ]);
  await expect(page.locator("#sync-status")).toHaveText("Progress synced.");
  const answered = {
    signature: requireValue(signatures[card.id], "answered card signature"),
    record: expect.objectContaining({
      lastResult: "correct",
      recallAttempts: 1,
      recallCorrect: 1,
      firstSeen: "2026-12-01",
      due: "2026-12-03"
    }) as unknown
  };
  expect(calls[1]?.requestBody).toEqual({ revision: 0, records: { [card.id]: answered } });
  // The retry uploads on top of the fresh GET, so the other device's record is kept unchanged.
  expect(calls[3]?.requestBody).toEqual({
    revision: 1,
    records: { [card.id]: answered, [other.id]: otherDevice[other.id] }
  });
  await expect(page.locator("#questions-done")).toHaveText(`2/${String(bank.questions.length)}`);
  await expectSavedAnswer(page, card.id);
  await expect.poll(async () => (await savedProgress(page))?.records?.[other.id]).toEqual(otherRecord);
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
  expect(calls[1]?.requestBody).toMatchObject({
    revision: 0,
    records: { [card.id]: { signature: expect.any(String), record: { lastResult: "correct", recallAttempts: 1 } } }
  });
  await expectSavedAnswer(page, card.id);
});

test("an invalid pair link clears the hash, opens the device settings and keeps the device key", async ({ page }) => {
  const calls = await stubProgress(page, method =>
    method === "GET" ? { status: 200, body: { revision: 0, records: {} } } : { status: 500, body: {} }
  );

  await openApp(page, "/#pair=not-a-device-key");

  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect(page.locator("#settings-view")).toBeVisible();
  await expect(page.locator('[data-mode="settings"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#progress-tools")).toHaveJSProperty("open", true);
  await expect(page.locator("#progress-status")).toHaveText("This resume link is incomplete.");
  const key = await deviceKey(page);
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(calls.map(({ method, status }) => ({ method, status }))).toEqual([{ method: "GET", status: 200 }]);

  // A link cut one character short is rejected too, and this browser keeps the key it already has.
  await page.goto("about:blank");
  await openApp(page, `/#pair=${key.slice(1)}`);
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect(page.locator("#progress-status")).toHaveText("This resume link is incomplete.");
  expect(await deviceKey(page)).toBe(key);
});

test("an external bank revision blocks the next local save and progress PUT", async ({ page }) => {
  const { bank } = await studyData();
  // The service takes no uploads, so this tab always has an answer the server lacks and any sync would PUT it.
  const calls = await stubProgress(page, method =>
    method === "GET" ? { status: 200, body: { revision: 0, records: {} } } : { status: 500, body: {} }
  );

  await openApp(page);
  await setFilter(page, "origin", "generated");
  const answered = await answer(page, "correct");
  await expect(page.locator("#sync-status")).toHaveText("Saved on this device. Sync will retry when you return.");
  await expectSavedAnswer(page, answered.id);
  await nextQuestion(page);
  calls.length = 0;
  const second = await page.context().newPage();
  try {
    await openApp(second);
    const key = await progressKey(page);
    const storageAfterExternalWrite = await second.evaluate(storageKey => {
      const current = localStorage.getItem(storageKey);
      if (current === null) throw new Error("The progress key was not saved before the other tab wrote it.");
      const progress = JSON.parse(current) as Record<string, unknown>;
      progress.bankRevision = `${String(progress.bankRevision)}-external`;
      localStorage.setItem(storageKey, JSON.stringify(progress));
      return Object.fromEntries(
        Object.keys(localStorage)
          .sort()
          .map(name => [name, localStorage.getItem(name)])
      );
    }, key);

    const blockedMessage = `${bank.title} changed in another tab. Reload this page to continue with the current question bank.`;
    await expect(page.locator("#bank-status")).toHaveText(blockedMessage);

    const card = await currentCard(page);
    if (card.answer === null) throw new Error(`${card.id} has no graded options`);
    await choice(page, card.answer).click();
    await expect(page.locator("#feedback")).toBeHidden();
    await openDevices(page);
    await progressSavesSettled(page);

    await expect(page.locator("#bank-status")).toBeVisible();
    await expect(page.locator("#bank-status")).toHaveText(blockedMessage);
    expect(calls).toEqual([]);
    expect(await localStorageSnapshot(page)).toEqual(storageAfterExternalWrite);

    // Coming back online reads the server but uploads nothing. A second attempt only starts once the first has
    // returned, so its GET proves the first attempt ended without a PUT.
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expectCalls(calls, [{ method: "GET", status: 200 }]);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expectCalls(calls, [
      { method: "GET", status: 200 },
      { method: "GET", status: 200 }
    ]);
    await progressSavesSettled(page);
    expect(await localStorageSnapshot(page)).toEqual(storageAfterExternalWrite);
    await expect(page.locator("#bank-status")).toHaveText(blockedMessage);
  } finally {
    await second.close();
  }
});

test("unreadable local progress is left byte-identical after an answer while sync keeps working", async ({ page }) => {
  const key = "a".repeat(64);
  const { bank } = await studyData();
  const storageKey = `${KEYS.profilePrefix}${key}/${encodeStorageId(bank.id)}`;
  const corrupt = "{ broken progress json";
  const calls = await stubProgress(page, method => {
    if (method === "GET") return { status: 200, body: { revision: 0, records: {} } };
    if (method === "PUT") return { status: 200, body: { revision: 1 } };
    return { status: 500, body: {} };
  });
  await page.addInitScript(
    ({ deviceStorageKey, deviceId, progressStorageKey, raw }) => {
      if (location.origin === "null") return;
      if (localStorage.getItem(deviceStorageKey) === null) localStorage.setItem(deviceStorageKey, deviceId);
      if (localStorage.getItem(progressStorageKey) === null) localStorage.setItem(progressStorageKey, raw);
    },
    { deviceStorageKey: KEYS.device, deviceId: key, progressStorageKey: storageKey, raw: corrupt }
  );

  await openApp(page);
  calls.length = 0;

  const card = await answer(page, "correct");
  await progressSavesSettled(page);
  await expectCalls(calls, [
    { method: "GET", status: 200 },
    { method: "PUT", status: 200 }
  ]);
  await expect(page.locator("#sync-status")).toHaveText("Progress synced.");
  await expect(page.locator("#storage-note")).toBeHidden();
  expect(await page.evaluate(name => localStorage.getItem(name), storageKey)).toBe(corrupt);
  expect(calls[1]?.requestBody).toMatchObject({
    revision: 0,
    records: { [card.id]: { signature: expect.any(String), record: { lastResult: "correct", recallAttempts: 1 } } }
  });
});
