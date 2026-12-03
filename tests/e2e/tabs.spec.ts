import {
  answer,
  chooseFile,
  currentCard,
  expect,
  nextQuestion,
  openApp,
  progressKey,
  reloadApp,
  requireValue,
  savedProgress,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

const customBank = {
  schemaVersion: 1,
  id: "e2e-tabs-custom-bank",
  title: "Two-tab custom bank",
  lectureNames: { "1": "Introduction" },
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
    },
    {
      id: "TABS-2",
      lecture: 1,
      kind: "generated",
      stem: "Which block lists the most important assets a business needs?",
      options: ["Key Resources", "Key Partners", "Cost Structure", "Value Propositions"],
      answer: 0,
      explanation: "Key Resources are the assets required to deliver the value proposition.",
      concept: "Key resources",
      page: null,
      slideTitle: "Business Model Canvas"
    }
  ]
};

async function openSecondTab(page: Page) {
  const second = await page.context().newPage();
  await openApp(second);
  return second;
}

test("an answer in one tab updates the other tab's counters and history record", async ({ page }) => {
  const { bank } = await studyData();
  await openApp(page);
  const second = await openSecondTab(page);
  try {
    await setFilter(page, "origin", "generated");
    const card = await answer(page, "correct");
    await expect
      .poll(async () => (await savedProgress(page))?.records?.[card.id])
      .toMatchObject({
        lastResult: "correct",
        recallAttempts: 1,
        recallCorrect: 1,
        firstSeen: "2026-12-01",
        due: "2026-12-03"
      });

    await expect(second.locator("#questions-done")).toHaveText(`1/${String(bank.questions.length)}`);
    await switchMode(second, "history");
    await expect(second.locator("#history-seen")).toHaveText(`1 / ${String(bank.questions.length)}`);
    await expect(second.locator(`[data-history-question="${card.id}"] .history-meta`).first()).toHaveText(
      "Generated practice question · Correct"
    );
  } finally {
    await second.close();
  }
});

test("each tab keeps its own mode, filters and queue position", async ({ page }) => {
  await openApp(page);
  const second = await openSecondTab(page);
  try {
    await setFilter(second, "origin", "generated");
    const secondCard = await currentCard(second);

    await setFilter(page, "origin", "original");
    const firstCard = await currentCard(page);
    expect(firstCard.id).not.toBe(secondCard.id);
    await answer(page, "correct");
    await nextQuestion(page);
    const nextFirstCard = await currentCard(page);
    expect(nextFirstCard.id).not.toBe(firstCard.id);
    await switchMode(page, "history");

    await expect(second.locator('[data-mode="practice"]')).toHaveAttribute("aria-pressed", "true");
    await expect(second.locator("#origin-filter")).toHaveValue("generated");
    expect((await currentCard(second)).id).toBe(secondCard.id);

    // Progress is shared, but each tab restores its own view after a reload.
    await expect
      .poll(async () => (await savedProgress(page))?.records?.[firstCard.id])
      .toMatchObject({ lastResult: "correct" });
    await reloadApp(page);
    await reloadApp(second);
    await expect(page.locator('[data-mode="history"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#origin-filter")).toHaveValue("original");
    await expect(second.locator('[data-mode="practice"]')).toHaveAttribute("aria-pressed", "true");
    await expect(second.locator("#origin-filter")).toHaveValue("generated");
    expect((await currentCard(second)).id).toBe(secondCard.id);
    await switchMode(page, "practice");
    expect((await currentCard(page)).id).toBe(nextFirstCard.id);
  } finally {
    await second.close();
  }
});

test("a custom bank imported in one tab reconfigures the other tab", async ({ page }) => {
  await openApp(page);
  const second = await openSecondTab(page);
  try {
    await switchMode(page, "settings");
    await chooseFile(page, page.locator("#import-bank"), { name: "tabs-custom-bank.json", json: customBank });

    await expect(page.locator("#bank-title")).toHaveText("Two-tab custom bank");
    await expect(second.locator("#bank-title")).toHaveText("Two-tab custom bank");
    await expect(second.locator("#bank-status")).toHaveText("Two-tab custom bank · 2 questions · imported bank.");
    await expect(second.locator("#questions-done")).toHaveText("0/2");
    await expect(second.locator("#question-title")).toHaveText(
      requireValue(customBank.questions[0], "first custom question").stem
    );
  } finally {
    await second.close();
  }
});

test("a reload restores an answer from pending-progress while another tab holds the save lock", async ({ page }) => {
  const { bank } = await studyData();
  // The progress API accepts uploads but never returns them, so after the reload the answer can only come from
  // this tab's pending-progress copy.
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
  let lockHeld = false;
  try {
    const initialProgress = await savedProgress(page);
    expect(initialProgress).not.toBeNull();
    expect(initialProgress?.records).toEqual({});
    expect(await page.evaluate(() => Boolean(navigator.locks))).toBe(true);
    await second.evaluate(lockName => {
      const lockWindow = window as Window & {
        releasePendingSaveLock?: () => void;
        pendingSaveLockAcquired?: boolean;
      };
      void navigator.locks.request(
        lockName,
        () =>
          new Promise<void>(resolve => {
            lockWindow.pendingSaveLockAcquired = true;
            lockWindow.releasePendingSaveLock = resolve;
          })
      );
    }, key);
    await expect
      .poll(() =>
        second.evaluate(
          () => (window as Window & { pendingSaveLockAcquired?: boolean }).pendingSaveLockAcquired === true
        )
      )
      .toBe(true);
    lockHeld = true;

    await setFilter(page, "origin", "generated");
    const card = await answer(page, "correct");
    const readPending = () =>
      page.evaluate(storageKey => {
        const stored = sessionStorage.getItem(storageKey);
        if (stored === null) return null;
        const pending: unknown = JSON.parse(stored);
        return pending;
      }, pendingKey);
    await expect.poll(readPending).not.toBeNull();
    await expect.poll(() => uploads.length).toBe(1);
    expect((await savedProgress(page))?.records).toEqual({});
    expect(await readPending()).toMatchObject({
      records: {
        [card.id]: {
          lastResult: "correct",
          recallAttempts: 1,
          recallCorrect: 1,
          firstSeen: "2026-12-01",
          due: "2026-12-03"
        }
      }
    });

    await reloadApp(page);
    await expect(page.locator("#questions-done")).toHaveText(`1/${String(bank.questions.length)}`);
    expect((await savedProgress(page))?.records).toEqual({});
    expect(await readPending()).toMatchObject({ records: { [card.id]: { lastResult: "correct" } } });
    // The restored answer is uploaded again, since the server still has nothing.
    expect(uploads).toHaveLength(2);
    expect(uploads[1]).toMatchObject({ revision: 0, records: { [card.id]: { record: { lastResult: "correct" } } } });

    await second.evaluate(() => {
      (window as Window & { releasePendingSaveLock?: () => void }).releasePendingSaveLock?.();
    });
    lockHeld = false;
    await expect
      .poll(async () => (await savedProgress(page))?.records?.[card.id])
      .toMatchObject({ lastResult: "correct", recallAttempts: 1, recallCorrect: 1 });
    await expect.poll(() => page.evaluate(storageKey => sessionStorage.getItem(storageKey), pendingKey)).toBeNull();
  } finally {
    if (lockHeld && !second.isClosed()) {
      await second.evaluate(() => {
        (window as Window & { releasePendingSaveLock?: () => void }).releasePendingSaveLock?.();
      });
    }
    await second.close();
  }
});
