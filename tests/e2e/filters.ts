import { expect, type Page } from "@playwright/test";

type FilterName = "lecture" | "origin" | "paper";

async function openFilterGroup(page: Page, filter: FilterName) {
  if (!(await page.locator("#filter-panel").evaluate(panel => (panel as HTMLDetailsElement).open))) {
    await page.locator("#filter-summary").click();
  }
  const group = page.locator(`#${filter}-filter`);
  // An open menu floats over the filters below it, so close any other open menu first, as a user would.
  for (const other of await page.locator(".filter-group[open]").all()) {
    if ((await other.getAttribute("id")) !== `${filter}-filter`) await other.locator("summary").click();
  }
  if (!(await group.evaluate(element => (element as HTMLDetailsElement).open))) {
    await group.locator("summary").click();
  }
  return group;
}

/** Selects only `value` in a filter group, or clears the group when `value` is "all". */
export async function setFilter(page: Page, filter: FilterName, value: string) {
  const group = await openFilterGroup(page, filter);
  for (const box of await group.getByRole("checkbox").all()) await box.setChecked(false);
  if (value !== "all") await group.locator(`input[value="${value}"]`).check();
}

/** Adds or removes one value from a filter group without touching the other selected values. */
export async function toggleFilter(page: Page, filter: FilterName, value: string) {
  const group = await openFilterGroup(page, filter);
  const box = group.locator(`input[value="${value}"]`);
  await box.setChecked(!(await box.isChecked()));
}

/** Asserts that exactly `values` are checked in a filter group. */
export async function expectFilterSelection(page: Page, filter: FilterName, values: readonly string[]) {
  const checked = page.locator(`#${filter}-filter input:checked`);
  await expect(checked).toHaveCount(values.length);
  for (const value of values) await expect(page.locator(`#${filter}-filter input[value="${value}"]`)).toBeChecked();
}
