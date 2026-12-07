import {
  KEYS,
  NOW,
  ORIGIN,
  answer,
  chooseFile,
  choice,
  currentCard,
  deviceKey,
  encodeStorageId,
  expect,
  modeButton,
  nextQuestion,
  openApp,
  progressKey,
  progressSavesSettled,
  reloadApp,
  requireValue,
  savedProgress,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";
import {
  expectCalls,
  expectRecoveryIgnoresBankSwitch,
  holdSaveLock,
  localStorageSnapshot,
  releaseSaveLock,
  stubProgress,
  type ProgressCall
} from "./storage-helpers.ts";

const strictCustomBank = {
  schemaVersion: 1,
  id: "e2e-tabs-custom-bank",
  questions: [
    {
      id: "TABS-1",
      lecture: 1,
      kind: "generated",
      stem: "Which Business Model Canvas block describes how a business earns money?",
      options: ["Customer Segments", "Revenue Streams", "Channels", "Key Resources"],
      answer: 1,
      explanation: "Revenue Streams describe the money earned from each customer segment.",
      concept: "Revenue streams",
      page: null,
      slideTitle: "Business Model Canvas"
    }
  ]
};

async function expectSavedAnswer(page: Page, questionId: string) {
  await expect
    .poll(async () => (await savedProgress(page))?.records?.[questionId])
    .toMatchObject({
      lastResult: "correct",
      recallAttempts: 1,
      recallCorrect: 1,
      firstSeen: "2026-12-01",
      due: "2026-12-03"
    });
}

async function openSecondTab(page: Page) {
  const second = await page.context().newPage();
  await openApp(second);
  return second;
}

test("a 409 retries with a fresh GET, merges the other device's record and syncs", async ({ page }) => {
  const { bank, defaultQuestionCount } = await studyData();
  const otherRecord = {
    practiceCount: 1,
    firstSeen: "2026-11-30",
    syncReviewedAt: NOW.getTime() - 86_400_000,
    recallAttempts: 1,
    recallCorrect: 1,
    recallStreak: 1,
    due: "2026-12-02",
    lastReviewed: "2026-11-30",
    lastResult: "correct"
  };
  let otherDevice: Record<string, { signature: string; record: typeof otherRecord }> = {};
  let puts = 0;
  const calls = await stubProgress(page, method => {
    if (method === "GET") return { status: 200, body: { revision: puts ? 1 : 0, records: puts ? otherDevice : {} } };
    puts += 1;
    return { status: puts === 1 ? 409 : 200, body: { revision: puts } };
  });

  await openApp(page);
  calls.length = 0;
  const signatures = requireValue((await savedProgress(page))?.questionSignatures, "question signatures");
  const shown = await currentCard(page);
  const other = requireValue(
    bank.questions.find(question => question.id !== shown.id && question.kind === "original"),
    "other exam question"
  );
  otherDevice = { [other.id]: { signature: requireValue(signatures[other.id], "signature"), record: otherRecord } };

  const card = await answer(page, "correct");
  await expectCalls(calls, [
    { method: "GET", status: 200 },
    { method: "PUT", status: 409 },
    { method: "GET", status: 200 },
    { method: "PUT", status: 200 }
  ]);
  expect(calls[3]?.requestBody).toMatchObject({
    revision: 1,
    records: { [card.id]: { record: { lastResult: "correct" } }, [other.id]: otherDevice[other.id] }
  });
  await expect(page.locator("#questions-done")).toHaveText(`2/${String(defaultQuestionCount)}`);
  await expectSavedAnswer(page, card.id);
  await expect.poll(async () => (await savedProgress(page))?.records?.[other.id]).toEqual(otherRecord);
});

test("410 on PUT and 410 on GET show the visible reload prompt while keeping local answers", async ({ page }) => {
  const reloadText = "Saved on this device. Reload to sync with the updated question bank.";
  const calls = await stubProgress(page, method =>
    method === "GET" ? { status: 200, body: { revision: 0, records: {} } } : { status: 410, body: {} }
  );
  await openApp(page);
  calls.length = 0;
  const card = await answer(page, "correct");
  await expectCalls(calls, [
    { method: "GET", status: 200 },
    { method: "PUT", status: 410 }
  ]);
  await expect(page.locator("#sync-status")).toHaveText(reloadText);
  await expect(page.getByRole("alert")).toContainText(reloadText);
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await expectSavedAnswer(page, card.id);

  const stale = await page.context().newPage();
  try {
    await stubProgress(stale, () => ({ status: 410, body: {} }));
    await stale.goto("/");
    await expect(stale.getByRole("alert")).toContainText(reloadText);
    await expect(stale.getByRole("button", { name: "Reload" })).toBeVisible();
    await expect(stale.locator("#sync-status")).toHaveText(reloadText);
  } finally {
    await stale.close();
  }
});

test.describe("invalid resume link on first run", () => {
  test.use({ tourSeen: false });

  test("invalid pair link clears the hash, opens Devices, keeps key and suppresses the tour", async ({ page }) => {
    const calls = await stubProgress(page, method =>
      method === "GET" ? { status: 200, body: { revision: 0, records: {} } } : { status: 500, body: {} }
    );
    await openApp(page, "/#pair=not-a-device-key");
    await expect(page).toHaveURL(`${ORIGIN}/`);
    await expect(modeButton(page, "settings")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#progress-tools")).toHaveJSProperty("open", true);
    await expect(page.locator("#progress-status")).toHaveText("This resume link is incomplete.");
    await expect(page.locator("#quick-tour")).toBeHidden();
    const key = await deviceKey(page);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(calls.map(({ method, status }) => ({ method, status }))).toEqual([{ method: "GET", status: 200 }]);

    await page.goto("about:blank");
    await openApp(page, `/#pair=${key.slice(1)}`);
    await expect(page).toHaveURL(`${ORIGIN}/`);
    await expect(page.locator("#progress-status")).toHaveText("This resume link is incomplete.");
    await expect(page.locator("#quick-tour")).toBeHidden();
    expect(await deviceKey(page)).toBe(key);
  });
});

async function writeExternalRevision(second: Page, storageKey: string) {
  return second.evaluate(key => {
    const progress = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    progress.bankRevision = `${String(progress.bankRevision)}-external`;
    localStorage.setItem(key, JSON.stringify(progress));
    return Object.fromEntries(
      Object.keys(localStorage)
        .sort()
        .map(name => [name, localStorage.getItem(name)])
    );
  }, storageKey);
}

async function expectBlockedSavesAndPuts(
  page: Page,
  calls: ProgressCall[],
  snapshot: Record<string, string | null>,
  blocked: string
) {
  const card = await currentCard(page);
  await choice(page, requireValue(card.answer, "card answer")).click();
  await expect(page.locator("#feedback")).toBeHidden();
  await progressSavesSettled(page);
  await expect(page.getByRole("alert")).toContainText(blocked);
  expect(calls).toEqual([]);
  expect(await localStorageSnapshot(page)).toEqual(snapshot);

  const read = { method: "GET", status: 200 };
  for (const expected of [[read], [read, read]]) {
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expectCalls(calls, expected, "Returning online on a stale bank sends only GET requests");
  }
  expect(await localStorageSnapshot(page)).toEqual(snapshot);
  await expect(page.getByRole("alert")).toContainText(blocked);
}

test("an external bank revision blocks local saves and PUTs and shows the visible reload banner", async ({ page }) => {
  const { course } = await studyData();
  const calls = await stubProgress(page, method =>
    method === "GET" ? { status: 200, body: { revision: 0, records: {} } } : { status: 500, body: {} }
  );
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const answered = await answer(page, "correct");
  await expectSavedAnswer(page, answered.id);
  await expect(page.locator("#sync-status")).toHaveText("Saved on this device. Sync could not upload this update.");
  await nextQuestion(page);
  calls.length = 0;

  const second = await openSecondTab(page);
  try {
    const snapshot = await writeExternalRevision(second, await progressKey(page));
    const blocked = `${course.title} changed in another tab. Reload this page to continue with the current question bank.`;
    await expect(page.getByRole("alert")).toContainText(blocked);
    await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
    await expectBlockedSavesAndPuts(page, calls, snapshot, blocked);
  } finally {
    await second.close();
  }
});

async function expectCorruptStartFreshRecovery(page: Page, storageKey: string, corrupt: string) {
  await page.evaluate(
    ({ name, text }) => {
      localStorage.setItem(name, text);
    },
    { name: storageKey, text: corrupt }
  );
  const fresh = await page.context().newPage();
  try {
    await stubProgress(fresh, () => ({ status: 200, body: { revision: 0, records: {} } }));
    await openApp(fresh);
    await fresh.getByRole("button", { name: "Use synced copy" }).click();
    await expect(fresh.locator("#app-notice-detail")).toContainText("No synced copy was found on the server.");
    await fresh.getByRole("button", { name: "Start fresh" }).click();
    await expect(fresh.getByRole("alert")).toBeHidden();
    await progressSavesSettled(fresh);
    expect((await savedProgress(fresh))?.records).toEqual({});
  } finally {
    await fresh.close();
  }
}

test("corrupt localStorage stays byte-identical and offers Use synced copy and Start fresh recovery", async ({
  page
}) => {
  const key = "a".repeat(64);
  const { bank } = await studyData();
  const storageKey = `${KEYS.profilePrefix}${key}/${encodeStorageId(bank.id)}`;
  const corrupt = "{ broken progress json";
  let remoteDoc: { revision: number; records: Record<string, unknown> } = { revision: 0, records: {} };
  const calls = await stubProgress(page, (method, body) => {
    if (method === "GET") return { status: 200, body: remoteDoc };
    remoteDoc = { revision: 1, records: (body as { records: Record<string, unknown> }).records };
    return { status: 200, body: { revision: 1 } };
  });
  await page.addInitScript(
    ({ deviceKeyName, deviceId, progressStorageKey, text }) => {
      if (location.origin === "null") return;
      if (localStorage.getItem(deviceKeyName) === null) localStorage.setItem(deviceKeyName, deviceId);
      if (localStorage.getItem(progressStorageKey) === null) localStorage.setItem(progressStorageKey, text);
    },
    { deviceKeyName: KEYS.device, deviceId: key, progressStorageKey: storageKey, text: corrupt }
  );
  await openApp(page);
  calls.length = 0;

  await expect(page.getByRole("alert")).toContainText("Saved progress in this browser could not be read");
  const card = await answer(page, "correct");
  await progressSavesSettled(page);
  await expectCalls(calls, [
    { method: "GET", status: 200 },
    { method: "PUT", status: 200 }
  ]);
  expect(await page.evaluate(name => localStorage.getItem(name), storageKey)).toBe(corrupt);

  await page.getByRole("button", { name: "Use synced copy" }).click();
  await expect(page.getByRole("alert")).toBeHidden();
  await expectSavedAnswer(page, card.id);
  await expectCorruptStartFreshRecovery(page, storageKey, corrupt);
  await expectRecoveryIgnoresBankSwitch(page, { id: bank.id, progressKey: storageKey }, strictCustomBank);
});

test("two tabs sync answers and custom banks, keep tab-local view, and recover from localStorage.clear()", async ({
  page
}) => {
  const { bank, course, defaultQuestionCount } = await studyData();
  await openApp(page);
  const second = await openSecondTab(page);
  try {
    await setFilter(second, "origin", "generated");
    const secondCard = await currentCard(second);
    await setFilter(page, "origin", "original");
    const firstCard = await answer(page, "correct");
    await expect(second.locator("#questions-done")).toHaveText(`1/${String(defaultQuestionCount)}`);
    expect((await currentCard(second)).id).toBe(secondCard.id);

    await switchMode(second, "history");
    await setFilter(second, "origin", "all");
    await expect(second.locator(`[data-history-question="${firstCard.id}"]`)).toBeVisible();
    await switchMode(page, "settings");
    await chooseFile(page, page.getByRole("button", { name: "Import JSON bank" }), {
      name: "tabs-bank.json",
      json: strictCustomBank
    });
    await expect(second.locator("#bank-status")).toHaveText(`${course.title} · 1 questions · imported bank.`);
    await expect(second.locator("#questions-done")).toHaveText("0/1");

    await page.evaluate(() => {
      localStorage.clear();
    });
    await expect(second.locator("#bank-status")).toHaveText(
      `${course.title} · ${String(bank.questions.length)} questions · default bank.`
    );
  } finally {
    await second.close();
  }
});

test("reload restores an answer from pending-progress while another tab holds the Web Lock", async ({ page }) => {
  const { defaultQuestionCount } = await studyData();
  const uploads: unknown[] = [];
  await page.context().route("**/api/progress**", async route => {
    const request = route.request();
    if (request.method() === "PUT") uploads.push(request.postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(request.method() === "PUT" ? { revision: 1 } : { revision: 0, records: {} })
    });
  });
  await openApp(page);
  const second = await openSecondTab(page);
  const key = await progressKey(page);
  const pendingKey = `${key}/pending-progress`;
  const readPending = () =>
    page.evaluate(name => JSON.parse(sessionStorage.getItem(name) ?? "null") as unknown, pendingKey);
  try {
    await holdSaveLock(second, key);
    await setFilter(page, "origin", "generated");
    const card = await answer(page, "correct");
    await expect.poll(readPending).toMatchObject({ records: { [card.id]: { lastResult: "correct" } } });
    await expect.poll(() => uploads.length).toBe(1);
    expect((await savedProgress(page))?.records).toEqual({});

    await reloadApp(page);
    await expect(page.locator("#questions-done")).toHaveText(`1/${String(defaultQuestionCount)}`);
    expect((await savedProgress(page))?.records).toEqual({});
    expect(uploads).toHaveLength(2);

    await releaseSaveLock(second);
    await expect
      .poll(async () => (await savedProgress(page))?.records?.[card.id])
      .toMatchObject({ lastResult: "correct" });
    await expect.poll(() => page.evaluate(name => sessionStorage.getItem(name), pendingKey)).toBeNull();
  } finally {
    await releaseSaveLock(second);
    if (!second.isClosed()) await second.close();
  }
});
