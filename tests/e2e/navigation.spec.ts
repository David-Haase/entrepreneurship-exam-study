import {
  KEYS,
  currentCard,
  expect,
  expectSnapshot,
  isProgressCall,
  openApp,
  reloadApp,
  setFilter,
  studyData,
  switchMode,
  test,
  type Mode
} from "./fixtures.ts";

const views: Record<Mode, string> = {
  practice: "#question-view",
  parked: "#parked-view",
  history: "#history-view",
  settings: "#settings-view"
};

test("mode buttons switch views, expose aria-pressed and survive a reload", async ({ page }) => {
  const { bank } = await studyData();
  const total = bank.questions.length;
  await openApp(page);

  for (const mode of ["parked", "history", "settings", "practice"] as const) {
    await switchMode(page, mode);
    for (const [other, selector] of Object.entries(views)) {
      await expect(page.locator(`[data-mode="${other}"]`)).toHaveAttribute("aria-pressed", String(other === mode));
      await expect(page.locator(selector)).toBeVisible({ visible: other === mode });
    }
    await expect(page.locator("#filter-panel")).toBeVisible({ visible: mode === "practice" || mode === "history" });
    await expect(page.locator("#daily-plan")).toBeVisible({ visible: mode === "practice" });

    if (mode === "parked") {
      await expect(page.locator("#parked-summary")).toHaveText("Park a question in Study to find it here.");
      await expect(page.locator("#parked-filters")).toBeHidden();
      await expect(page.locator("#parked-title")).toBeFocused();
    } else if (mode === "history") {
      await expect(page.locator("#history-seen")).toHaveText(`0 / ${String(total)}`);
      await expect(page.locator("#history-accuracy")).toHaveText("—");
      await expect(page.locator("#history-count")).toHaveText("Questions you work through will appear here.");
      await expect(page.locator("#recall-day-detail")).toHaveText(
        "The timeline starts with your first multiple-choice answer without slides."
      );
      await expectSnapshot(page, "progress-empty.png");
    } else if (mode === "settings") {
      await expect(page.locator("#settings-title")).toBeFocused();
      await expect(page.locator("#bank-status")).toHaveText(
        `${bank.title} · ${String(total)} questions · default bank.`
      );
      await expect(page.locator("#restore-bank")).toBeDisabled();
    }
  }

  await switchMode(page, "history");
  await reloadApp(page);
  await expect(page.locator('[data-mode="history"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#history-view")).toBeVisible();
});

test("filters narrow the queue, count active filters and show an empty state", async ({ page }) => {
  const { bank } = await studyData();
  await openApp(page);
  const lectures = new Set(bank.questions.map(question => question.lecture));
  const papers = new Set(bank.questions.flatMap(question => (question.kind === "original" ? [question.paper] : [])));
  await expect(page.locator("#lecture-filter option")).toHaveCount(lectures.size + 1);
  await expect(page.locator("#paper-filter option")).toHaveCount(papers.size + 1);
  await expect(page.locator("#lecture-filter option").first()).toHaveText("All lectures");
  await expect(page.locator('#lecture-filter option[value="1"]')).toHaveText("Lecture 1: Introduction");
  await expect(page.locator('#paper-filter option[value="S24"]')).toHaveText("Summer 2024 (S24)");
  await expect(page.locator("#filter-summary")).toHaveText("Filters");

  await setFilter(page, "lecture", "2");
  await expect(page.locator("#filter-summary")).toHaveText("Filters (1 active)");
  await expect(page.locator("#lecture-label")).toHaveText(/^Lecture 2( · Slide \d+)?$/);
  expect((await currentCard(page)).question.lecture).toBe(2);

  await setFilter(page, "origin", "original");
  await expect(page.locator("#filter-summary")).toHaveText("Filters (2 active)");
  await expect(page.locator("#origin")).toHaveText(/^Original exam question · .+ · Q\S+$/);
  expect((await currentCard(page)).question).toMatchObject({ lecture: 2, kind: "original" });

  await setFilter(page, "lecture", "all");
  await setFilter(page, "origin", "all");
  await setFilter(page, "paper", "S24");
  await expect(page.locator("#filter-summary")).toHaveText("Filters (1 active)");
  await expect(page.locator("#origin")).toHaveText(/^Original exam question · Summer 2024 · Q\S+$/);
  expect((await currentCard(page)).question.paper).toBe("S24");

  await setFilter(page, "origin", "generated");
  await expect(page.locator("#filter-summary")).toHaveText("Filters (2 active)");
  await expect(page.locator("#question-view")).toBeHidden();
  await expect(page.locator("#empty-view")).toBeVisible();
  await expect(page.locator("#empty-title")).toHaveText("No questions match");
  await expect(page.locator("#empty-message")).toHaveText("Choose another lecture, origin or exam paper.");
  await expect(page.locator("#empty-action")).toBeHidden();
  await expectSnapshot(page, "filters-empty.png");

  await reloadApp(page);
  await expect(page.locator("#lecture-filter")).toHaveValue("all");
  await expect(page.locator("#origin-filter")).toHaveValue("generated");
  await expect(page.locator("#paper-filter")).toHaveValue("S24");
  await expect(page.locator("#empty-title")).toHaveText("No questions match");
});

test("the filter panel is collapsed on narrow screens", async ({ page, isMobile }) => {
  await openApp(page);
  const panel = page.locator("#filter-panel");
  await expect(panel).toHaveJSProperty("open", !isMobile);
  await expect(page.locator("#filter-summary")).toBeVisible({ visible: isMobile });
  await expect(page.locator("#lecture-filter")).toBeVisible({ visible: !isMobile });
  await expect(page.locator("#sidebar-toggle")).toBeVisible({ visible: !isMobile });
  await expectSnapshot(page, "layout.png", { fullPage: false });

  if (isMobile) {
    await page.locator("#filter-summary").click();
    await expect(panel).toHaveJSProperty("open", true);
    await expect(page.locator("#lecture-filter")).toBeVisible();
  }
});

test("the collapsed sidebar is remembered", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar toggle only exists on wide screens.");
  await openApp(page);
  const toggle = page.locator("#sidebar-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAttribute("aria-label", "Collapse sidebar");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAttribute("aria-label", "Expand sidebar");
  await expect(page.locator("#study-layout")).toHaveAttribute("data-sidebar-collapsed", "");
  await expect(page.locator("#sidebar-controls")).toBeHidden();
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.sidebar)).toBe("true");

  await reloadApp(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#study-layout")).toHaveAttribute("data-sidebar-collapsed", "");
  await expectSnapshot(page, "sidebar-collapsed.png", { fullPage: false });

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#sidebar-controls")).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.sidebar)).toBe("false");
});

test("a failed question bank request shows the load error", async ({ page }) => {
  const progressCalls: string[] = [];
  page.on("request", request => {
    if (isProgressCall(request.url())) progressCalls.push(request.method());
  });
  await page.route("**/questions.json", route => route.abort());
  await page.goto("/");

  await expect(page.locator("#empty-view")).toBeVisible();
  await expect(page.locator("#empty-title")).toHaveText("Question bank could not load");
  await expect(page.locator("#empty-message")).toHaveText("Check your connection and reload to continue studying.");
  await expect(page.locator("#question-view")).toBeHidden();
  await expect(page.locator("#copy-resume")).toBeHidden();
  expect(progressCalls).toEqual([]);
  await expectSnapshot(page, "bank-load-error.png", { fullPage: false });
});
