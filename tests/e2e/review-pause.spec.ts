import type { APIRequestContext, Page } from "@playwright/test";
import {
  answer,
  currentCard,
  deviceKey,
  expect,
  openApp,
  reloadApp,
  requireValue,
  savedProgress,
  serverProgress,
  setFilter,
  switchMode,
  test
} from "./fixtures.ts";

async function selectScope(page: Page) {
  await setFilter(page, "lecture", "1");
  await setFilter(page, "origin", "generated");
}

async function scheduleDueQuestion(page: Page, request: APIRequestContext) {
  await openApp(page);
  await selectScope(page);
  const { id } = await answer(page, "correct");
  const key = await deviceKey(page);
  const readRecord = async () => (await serverProgress(request, key)).records[id]?.record;
  await expect.poll(readRecord).toMatchObject({ due: expect.any(String) });
  const record = await readRecord();
  const due = requireValue(typeof record?.due === "string" ? record.due : undefined, "scheduled due date");
  await page.clock.setFixedTime(new Date(`${due}T10:00:00+01:00`));
  return { id, due, readRecord };
}

test("pause reviews keeps due dates intact across settings, the Due now control, tabs, and reload", async ({
  page,
  request
}) => {
  const { id, due, readRecord } = await scheduleDueQuestion(page, request);
  const study = await page.context().newPage();
  await openApp(study);
  await selectScope(study);
  const count = study.locator("#daily-due");
  const status = study.locator("#question-status");
  const resume = study.getByRole("button", { name: "Resume reviews" });
  await expect(count).toHaveText("1");
  expect((await currentCard(study)).id).toBe(id);

  await switchMode(page, "settings");
  const pause = page.getByLabel("Pause scheduled reviews");
  await pause.check();
  await expect(resume).toBeVisible();
  await expect(status).toHaveText("New");
  await expect(count).toHaveText("1");

  await reloadApp(study);
  await expect(resume).toBeVisible();
  await expect(status).toHaveText("New");
  await resume.click();
  await expect(pause).not.toBeChecked();
  await expect(status).toHaveText("Review");
  expect((await currentCard(study)).id).toBe(id);
  await expect(count).toHaveText("1");
  await expect.poll(async () => (await savedProgress(study))?.records?.[id]).toMatchObject({ due });
  await expect.poll(readRecord).toMatchObject({ due });
});
