import {
  currentCard,
  expect,
  expectFilterSelection,
  expectNoHorizontalOverflow,
  modeButton,
  openApp,
  reloadApp,
  setFilter,
  studyData,
  switchMode,
  test,
  toggleFilter,
  type Page
} from "./fixtures.ts";

type BankQuestion = Awaited<ReturnType<typeof studyData>>["bank"]["questions"][number];

const countText = (count: number) =>
  count ? `${String(count)} ${count === 1 ? "question" : "questions"}` : "No questions match these filters.";

const boxOf = (page: Page, selector: string) =>
  page.locator(selector).evaluate(element => {
    const { left, right, top, height } = element.getBoundingClientRect();
    return { left, right, top, height };
  });

async function showAllQuestionsInHistory(page: Page) {
  await switchMode(page, "history");
  await page.locator("#history-status").selectOption("all");
}

const expectHistoryCount = (page: Page, questions: readonly BankQuestion[]) =>
  expect(page.locator("#history-count")).toHaveText(countText(questions.length));

async function questionGroups() {
  const { bank } = await studyData();
  const inLectures = (...wanted: number[]) => bank.questions.filter(question => wanted.includes(question.lecture));
  const originalOnly = (list: readonly BankQuestion[]) => list.filter(question => question.kind === "original");
  const lecture2and3 = inLectures(2, 3);
  // The test only proves something if each filter removes some questions.
  expect(inLectures(2).length).toBeGreaterThan(0);
  expect(inLectures(3).length).toBeGreaterThan(0);
  expect(originalOnly(lecture2and3).length).toBeLessThan(lecture2and3.length);
  return { all: bank.questions, inLectures, originalOnly, lecture2and3 };
}

test("several values in one filter combine and a second filter narrows them", async ({ page }) => {
  const groups = await questionGroups();
  await openApp(page);
  await showAllQuestionsInHistory(page);
  await expectHistoryCount(page, groups.all);

  await toggleFilter(page, "lecture", "2");
  await expectHistoryCount(page, groups.inLectures(2));
  await toggleFilter(page, "lecture", "3");
  await expectHistoryCount(page, groups.lecture2and3);
  await expect(page.locator("#lecture-filter .filter-value")).toHaveText("2 selected");
  await expect(page.locator("#filter-summary")).toHaveText("Filters (1 active)");

  await toggleFilter(page, "origin", "original");
  await expectHistoryCount(page, groups.originalOnly(groups.lecture2and3));
  await expect(page.locator("#filter-summary")).toHaveText("Filters (2 active)");

  await setFilter(page, "origin", "all");
  await setFilter(page, "lecture", "all");
  await expect(page.locator("#filter-summary")).toHaveText("Filters");
  await expectHistoryCount(page, groups.all);
});

test("the selection survives a reload and can be reduced again", async ({ page }) => {
  const groups = await questionGroups();
  await openApp(page);
  await toggleFilter(page, "lecture", "2");
  await toggleFilter(page, "lecture", "3");
  await toggleFilter(page, "origin", "original");

  await reloadApp(page);
  await expectFilterSelection(page, "lecture", ["2", "3"]);
  await expectFilterSelection(page, "origin", ["original"]);
  await showAllQuestionsInHistory(page);
  await expectHistoryCount(page, groups.originalOnly(groups.lecture2and3));

  await toggleFilter(page, "lecture", "2");
  await expectFilterSelection(page, "lecture", ["3"]);
  await expectHistoryCount(page, groups.originalOnly(groups.inLectures(3)));
});

test("a filter menu floats over the page and closes on Escape, an outside click or tabbing away", async ({ page }) => {
  await openApp(page);
  const menu = page.locator("#lecture-filter");
  const options = menu.locator(".filter-options");
  const heightBefore = await page.locator("#filter-panel").evaluate(panel => panel.getBoundingClientRect().height);

  await menu.locator("summary").click();
  await expect(options).toBeVisible();
  // Opening the menu must not push the rest of the sidebar down.
  const heightOpen = await page.locator("#filter-panel").evaluate(panel => panel.getBoundingClientRect().height);
  expect(heightOpen).toBe(heightBefore);

  await page.keyboard.press("Escape");
  await expect(options).toBeHidden();
  await expect(menu.locator("summary")).toBeFocused();

  await menu.locator("summary").click();
  await expect(options).toBeVisible();
  await page.locator("#question-title").click();
  await expect(options).toBeHidden();

  await menu.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(options).toBeVisible();
  await modeButton(page, "history").focus();
  await expect(options).toBeHidden();
});

test("a menu left open closes when the filter panel collapses on a narrow screen", async ({ page }) => {
  await openApp(page);
  await page.locator("#lecture-filter summary").click();
  await expect(page.locator("#lecture-filter")).toHaveJSProperty("open", true);

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("#filter-panel")).toHaveJSProperty("open", false);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator("#filter-panel")).toHaveJSProperty("open", true);
  await expect(page.locator("#lecture-filter")).toHaveJSProperty("open", false);
});

test("filter menus keep their name and value on one row and fit the screen on a phone @mobile", async ({ page }) => {
  await openApp(page);
  await page.locator("#filter-summary").click();
  for (const filter of ["lecture", "origin", "paper"] as const) {
    const name = await boxOf(page, `#${filter}-filter .filter-name`);
    const value = await boxOf(page, `#${filter}-filter .filter-value`);
    expect(value.left).toBeGreaterThan(name.right);
    expect(Math.abs(value.top - name.top)).toBeLessThan(name.height);
    await expect(page.locator(`#${filter}-filter summary`)).toHaveCSS("list-style-type", "none");
  }
  await page.locator("#origin-filter summary").click();
  await expect(page.locator("#origin-filter .filter-options")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("Study only draws questions from the selected lectures", async ({ page }) => {
  await openApp(page);
  await toggleFilter(page, "lecture", "2");
  await toggleFilter(page, "lecture", "3");
  expect([2, 3]).toContain((await currentCard(page)).question.lecture);

  await switchMode(page, "history");
  await switchMode(page, "practice");
  expect([2, 3]).toContain((await currentCard(page)).question.lecture);
});
