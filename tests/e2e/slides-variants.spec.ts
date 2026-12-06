import type { APIRequestContext } from "@playwright/test";
import {
  advanceUntil,
  answer,
  currentCard,
  deviceKey,
  displayedOrder,
  expect,
  expectExplanation,
  isProgressCall,
  nextQuestion,
  openApp,
  reloadApp,
  requireValue,
  savedProgress,
  serverProgress,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

async function choosePreview(page: Page, value: "auto" | "true" | "false") {
  await switchMode(page, "settings");
  await page.getByLabel("Source preview after answering").selectOption(value);
  await switchMode(page, "practice");
}

async function expectPreviewOfLectureSource(page: Page) {
  const href = requireValue(await page.locator("#lecture-source a").getAttribute("href"), "lecture source href");
  const match = requireValue(/^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/.exec(href), "lecture source URL match");
  const deck = requireValue(match[1], "lecture source deck");
  const slide = requireValue(match[2], "lecture source slide");
  await expect(page.locator("#slide-preview")).toBeVisible();
  await expect(page.locator("#slide-preview-label")).toHaveText(
    requireValue(await page.locator("#lecture-source a").textContent(), "lecture source label")
  );
  await expect(page.locator("#slide-preview-link")).toHaveAttribute("href", href);
  await expect(page.locator("#slide-preview-link")).toHaveAttribute("target", "_blank");
  await expect(page.locator("#slide-preview-image")).toHaveAttribute("src", `slide-previews/${deck}-${slide}.webp`);
  await expect
    .poll(() => page.locator("#slide-preview-image").evaluate(image => (image as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.locator("#slide-preview-unavailable")).toBeHidden();
  return href;
}

async function expectViewerClosePaths(page: Page, href: string) {
  const viewer = page.locator("#slide-viewer");
  const expand = page.getByRole("button", { name: "Expand slide" });
  await expand.click();
  await expect(viewer).toBeVisible();
  await expect(page.locator("#slide-viewer-title")).toHaveText(
    requireValue(await page.locator("#slide-preview-label").textContent(), "slide preview label")
  );
  await expect(page.locator("#slide-viewer-pdf")).toHaveAttribute("href", href);
  await expect(page.locator("#slide-viewer-image")).toHaveAttribute(
    "src",
    requireValue(await page.locator("#slide-preview-image").getAttribute("src"), "slide preview image source")
  );
  await expect(page.locator("#slide-viewer-error")).toBeHidden();
  await page.getByRole("button", { name: "Close slide" }).click();
  await expect(viewer).toBeHidden();

  await page.keyboard.press("f");
  await expect(viewer).toBeVisible();
  await page.keyboard.press("f");
  await expect(viewer).toBeHidden();

  await expand.click();
  await expect(viewer).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(viewer).toBeHidden();
}

async function expectAssistedAttempt(page: Page) {
  await page.locator("#question-title").focus();
  const helper = page.locator("#unknown-choice");
  await expect(page.locator("#unknown-label")).toHaveText("Practice with slide");
  await expect(helper).toHaveAttribute("aria-controls", "slide-preview");
  await expect(helper).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("5");
  await expect(page.locator("#slide-peek-tools")).toBeVisible();
  await expect(page.locator("#slide-peek-note")).toHaveText("No score. You’ll see this question again.");
  await expect(page.locator("#slide-preview")).toBeVisible();
  await expect(page.locator("#question-status")).toHaveText("Assisted");
  await expect(page.getByRole("button", { name: /Reveal answer/ })).toBeVisible();

  await page.getByRole("button", { name: "Hide slide" }).click();
  await expect(page.locator("#slide-preview")).toBeHidden();
  await expect(page.locator("#unknown-label")).toHaveText("Show slide again");

  await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Practiced with slide");
  await expect(page.locator("#schedule")).toHaveText("Try it from memory after 10–15 other questions.");
  await expect(page.getByRole("button", { name: "Review again" })).toBeHidden();
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "Review 2 Dec"]);
}

async function expectPdfEndpointsAndSourceLinks(page: Page, request: APIRequestContext) {
  const { course } = await studyData();
  await setFilter(page, "origin", "all");
  await setFilter(page, "paper", "S24");
  await page.getByRole("button", { name: "Show sources" }).click();
  const links = page.locator("#question-meta a");
  const hrefs = await links.evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute("href") ?? ""));
  expect(hrefs.some(href => /^papers\/S24\.pdf#page=\d+$/.test(href))).toBe(true);
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }

  const pdfs = [...Object.values(course.sourceFiles.slides), ...Object.values(course.sourceFiles.papers)];
  expect(pdfs.length).toBeGreaterThan(0);
  for (const path of pdfs) {
    const head = await request.head(`/${path}`);
    expect(head.status(), path).toBe(200);
    expect(head.headers()["content-type"]).toBe("application/pdf");
    expect(head.headers()["accept-ranges"]).toBe("bytes");
    const size = Number(head.headers()["content-length"]);
    const range = await request.get(`/${path}`, { headers: { Range: "bytes=0-4" } });
    expect(range.status(), path).toBe(206);
    expect(range.headers()["content-range"]).toBe(`bytes 0-4/${String(size)}`);
    expect((await range.body()).toString("latin1")).toBe("%PDF-");
  }
  const preview = await request.get("/slide-previews/L4-11.webp");
  expect(preview.status()).toBe(200);
  expect(preview.headers()["content-type"]).toBe("image/webp");
}

test("slide preview, viewer close paths, assisted practice, and PDF range support", async ({ page, request }) => {
  await openApp(page);
  await setFilter(page, "origin", "generated");
  await expect(page.locator("#slide-preview")).toBeHidden();
  await answer(page, "correct");
  const href = await expectPreviewOfLectureSource(page);
  await expectViewerClosePaths(page, href);

  await choosePreview(page, "false");
  await expect(page.locator("#slide-preview")).toBeHidden();
  await choosePreview(page, "auto");
  await expect(page.locator("#slide-preview")).toBeVisible();

  await nextQuestion(page);
  await expectAssistedAttempt(page);
  await expect(page.locator("#questions-done")).toHaveText(/^1\//);
  await expectPdfEndpointsAndSourceLinks(page, request);
});

async function expectSamplingToggleSyncAndRestore(page: Page, request: APIRequestContext, canonicalStem: string) {
  await switchMode(page, "settings");
  const rotate = page.getByLabel("Rotate question samples");
  const exam = page.getByLabel("Include past-exam questions");
  await expect(rotate).toBeChecked();
  await expect(exam).toBeChecked();

  const upload = page.waitForRequest(call => isProgressCall(call.url()) && call.method() === "PUT");
  await rotate.uncheck();
  await expect(exam).toBeDisabled();
  await upload;
  await expect
    .poll(() => savedProgress(page, "/scenario-samples"))
    .toMatchObject({ sampling: { enabled: false }, examSamples: { enabled: true } });
  const remote = await serverProgress(request, await deviceKey(page));
  expect(remote.sampling).toMatchObject({ sampling: { enabled: false }, examSamples: { enabled: true } });
  expect(Object.keys(remote.records)).not.toContain("@study/scenario-samples");

  await switchMode(page, "practice");
  await expect(page.locator("#sample-status")).toBeHidden();
  await expect(page.locator("#question-title")).toHaveText(canonicalStem);

  await switchMode(page, "settings");
  await rotate.check();
  await expect(exam).toBeEnabled();
  await switchMode(page, "practice");
  await expect(page.locator("#sample-status")).toHaveText("Sample 1/3");
}

async function queueAndAnswerSampleTwo(page: Page, cardId: string, nextSampleStem: string) {
  await switchMode(page, "history");
  await page.locator(`[data-history-question="${cardId}"]`).click();
  await page.getByRole("button", { name: "Queue for review" }).click();
  await switchMode(page, "practice");
  await nextQuestion(page);

  const sample = await currentCard(page);
  expect(sample).toMatchObject({ id: cardId, sample: 2, stem: nextSampleStem });
  await expect(page.locator("#sample-status")).toHaveText("Sample 2/3");
  await expect(page.locator("#question-status")).toHaveText("Review");

  const order = await displayedOrder(page);
  await answer(page, "correct");
  await expectExplanation(page, sample, order);
  await expect
    .poll(async () => (await savedProgress(page))?.records?.[cardId])
    .toMatchObject({ recallAttempts: 2, recallCorrect: 2, lastResult: "correct" });
}

test("scenario samples rotate 1 to 2 and toggling rotation syncs and immediately restores the badge", async ({
  page,
  request
}) => {
  const { variants } = await studyData();
  await openApp(page);
  await setFilter(page, "lecture", "1");
  await setFilter(page, "origin", "generated");
  const card = await advanceUntil(page, item => item.id in variants);
  const badge = page.locator("#sample-status");
  await expect(badge).toHaveText("Sample 1/3");
  await expect(page.locator("#exam-wording")).toBeHidden();

  await expectSamplingToggleSyncAndRestore(page, request, card.question.stem);
  await reloadApp(page);
  await expect(badge).toHaveText("Sample 1/3");

  await answer(page, "correct");
  await expect(badge).toHaveText("Sample 1/3");
  const nextSample = requireValue(requireValue(variants[card.id], `samples for ${card.id}`)[0], "sample 2");
  await queueAndAnswerSampleTwo(page, card.id, nextSample.stem);
});

test("another tab's sampling change redraws the open question before grading", async ({ page }) => {
  const { variants } = await studyData();
  await openApp(page);
  await setFilter(page, "lecture", "1");
  await setFilter(page, "origin", "generated");
  const original = await advanceUntil(page, card => {
    const sample = variants[card.id]?.[0];
    return sample !== undefined && sample.answer !== card.answer;
  });
  const alternate = requireValue(variants[original.id]?.[0], "sample two with a different correct answer");
  await answer(page, "correct");
  await switchMode(page, "history");
  await page.getByRole("button").filter({ hasText: original.stem }).click();
  await page.getByRole("button", { name: "Queue for review" }).click();
  await switchMode(page, "practice");
  await nextQuestion(page);
  await expect(page.getByRole("heading", { name: alternate.stem, exact: true })).toBeVisible();

  const other = await page.context().newPage();
  try {
    await openApp(other);
    await switchMode(other, "settings");
    await other.getByLabel("Rotate question samples").uncheck();
    await expect(page.getByRole("heading", { name: original.stem, exact: true })).toBeVisible();
    await expect(page.locator("#sample-status")).toBeHidden();
    const correct = requireValue(
      original.options[requireValue(original.answer, "correct index")],
      "correct answer text"
    );
    await page.getByRole("button", { name: correct, exact: true }).click();
    await expect(page.getByRole("heading", { name: "Correct", exact: true })).toBeVisible();
    await expect
      .poll(async () => (await savedProgress(page))?.records?.[original.id])
      .toMatchObject({ recallAttempts: 2, recallCorrect: 2, lastResult: "correct" });
  } finally {
    await other.close();
  }
});
