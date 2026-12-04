import {
  chooseFile,
  copiedText,
  expect,
  isProgressCall,
  openApp,
  stubClipboard,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";
import { holdProgressGet } from "./storage-helpers.ts";

const correctAnswer = "Revenue Streams";
const question = {
  id: "RESUME-1",
  lecture: 1,
  kind: "generated",
  stem: "Which Business Model Canvas block describes how a business earns money?",
  options: ["Customer Segments", correctAnswer, "Channels", "Key Resources"],
  answer: 1,
  explanation: "Revenue Streams describe the money earned from each customer segment.",
  concept: "Revenue streams",
  page: null,
  slideTitle: "Business Model Canvas"
};
const replacementBank = { schemaVersion: 1, id: "e2e-resume-bank", questions: [question] };

const isReplacementProgress = (url: string) =>
  isProgressCall(url) && new URL(url).searchParams.get("bank") === replacementBank.id;

async function copyResumeLink(page: Page) {
  await stubClipboard(page, "accept");
  await openApp(page);
  await page.getByRole("button", { name: "Copy resume link", exact: true }).click();
  return copiedText(page);
}

async function expectReplacementBankWorks(page: Page) {
  await expect(page.getByRole("heading", { name: question.stem, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy resume link", exact: true })).toBeVisible();
  const upload = page.waitForRequest(request => isReplacementProgress(request.url()) && request.method() === "PUT");
  await page.getByRole("button", { name: correctAnswer, exact: true }).click();
  await expect(page.getByRole("heading", { name: "Correct", exact: true })).toBeVisible();
  expect((await upload).postDataJSON()).toMatchObject({
    records: { [question.id]: { record: { recallAttempts: 1, lastResult: "correct" } } }
  });
}

test("a resume link waits for the replacement bank and opens its Study screen", async ({ page }) => {
  const { bank } = await studyData();
  const link = await copyResumeLink(page);
  await switchMode(page, "settings");
  const resuming = await page.context().newPage();
  const original = await holdProgressGet(resuming, bank.id);
  const replacement = await holdProgressGet(resuming, replacementBank.id);
  const opening = resuming.getByText("Opening your study progress", { exact: true });
  try {
    await resuming.goto(link, { waitUntil: "domcontentloaded" });
    await original.held;
    await expect(opening).toBeVisible();
    await chooseFile(page, page.getByRole("button", { name: "Import JSON bank" }), {
      name: "replacement-bank.json",
      json: replacementBank
    });
    await expect(resuming.locator("#bank-status")).toContainText("1 questions · imported bank");
    original.release();
    await replacement.held;
    await expect(opening).toBeVisible();

    const response = resuming.waitForResponse(item => isReplacementProgress(item.url()) && item.ok());
    replacement.release();
    await response;
    await expectReplacementBankWorks(resuming);
  } finally {
    original.release();
    replacement.release();
    await resuming.close();
  }
});
