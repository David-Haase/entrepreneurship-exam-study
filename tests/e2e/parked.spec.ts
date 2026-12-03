import { currentCard, expect, expectSnapshot, openApp, studyData, switchMode, test } from "./fixtures.ts";

test("parked cards can be listed, searched, sorted, opened and unparked", async ({ page }) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);
  const parkButton = page.locator("#park-question");
  const count = page.locator("#parked-count");
  await expect(count).toBeHidden();
  await expect(parkButton).toHaveText("Park for later");

  const first = await currentCard(page);
  await parkButton.click();
  await expect(page.locator("#announcement")).toHaveText("Question parked.");
  await expect(count).toHaveText("1");
  await expect(page.locator("#questions-done")).toHaveText(`1/${String(total)}`);
  const second = await currentCard(page);
  expect(second.id).not.toBe(first.id);
  await parkButton.click();
  await expect(count).toHaveText("2");
  await expect(page.locator("#questions-done")).toHaveText(`2/${String(total)}`);

  await switchMode(page, "parked");
  const summary = page.locator("#parked-summary");
  const stems = page.locator("#parked-list .history-stem");
  await expect(summary).toHaveText("2 parked questions");
  await expect(page.locator("#parked-filters")).toBeVisible();
  await expect(page.locator("#parked-sort")).toHaveValue("recent");
  await expect(stems).toHaveText([second.stem, first.stem]);
  await expect(page.locator(`[data-parked-question="${first.id}"] .history-meta`)).toContainText(
    first.options.length ? "Multiple choice" : "Written response"
  );
  await expectSnapshot(page, "parked-list.png");

  await page.locator("#parked-sort").selectOption("oldest");
  await expect(stems).toHaveText([first.stem, second.stem]);

  const search = page.locator("#parked-search");
  await search.fill(first.stem);
  await expect(summary).toHaveText("1 of 2 parked questions");
  await expect(stems).toHaveText([first.stem]);
  await search.fill("zzzz no such parked card");
  await expect(summary).toHaveText("No matches among 2 parked questions.");
  await expect(stems).toHaveCount(0);
  await search.fill("");
  await expect(stems).toHaveCount(2);

  // Open the oldest card: the parked session continues with the next parked card.
  await page.locator(`[data-parked-question="${first.id}"]`).click();
  await expect(page.locator("#parked-view")).toBeHidden();
  await expect(page.locator("#question-title")).toHaveText(first.stem);
  await expect(page.locator("#parked-actions")).toBeVisible();
  await expect(parkButton).toHaveText("Unpark question");
  await parkButton.click();
  await expect(page.locator("#announcement")).toHaveText("Question unparked.");
  await expect(page.locator("#parked-view")).toBeVisible();
  await expect(summary).toHaveText("1 parked question");
  await expect(stems).toHaveText([second.stem]);
  await expect(page.locator(`[data-parked-question="${second.id}"]`)).toBeFocused();
  await expect(count).toHaveText("1");

  await page.locator(`[data-parked-question="${second.id}"]`).click();
  await expect(page.locator("#question-title")).toHaveText(second.stem);
  await page.locator("#parked-back").click();
  await expect(page.locator("#parked-view")).toBeVisible();
  await expect(page.locator(`[data-parked-question="${second.id}"]`)).toBeFocused();

  await switchMode(page, "practice");
  await expect(page.locator("#questions-done")).toHaveText(`1/${String(total)}`);
});
