import {
  answer,
  expect,
  expectSnapshot,
  openApp,
  requireValue,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

async function choosePreview(page: Page, value: "auto" | "true" | "false") {
  await switchMode(page, "settings");
  await page.locator("#settings-slide-preview").selectOption(value);
  await switchMode(page, "practice");
}

/** The preview shows the lecture source slide as `slide-previews/<deck>-<page>.webp`. */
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
  await expect(page.locator("#slide-preview-image-link")).toHaveAttribute("href", href);
  await expect(page.locator("#slide-preview-image")).toHaveAttribute("src", `slide-previews/${deck}-${slide}.webp`);
  await expect
    .poll(() => page.locator("#slide-preview-image").evaluate(image => (image as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.locator("#slide-preview-unavailable")).toBeHidden();
  return href;
}

test("the slide preview appears after answering on wide screens and follows the preference", async ({
  page,
  isMobile
}) => {
  await openApp(page);
  await setFilter(page, "origin", "generated");
  await expect(page.locator("#slide-preview")).toBeHidden();
  await answer(page, "correct");
  if (isMobile) await expect(page.locator("#slide-preview")).toBeHidden();
  else await expectPreviewOfLectureSource(page);

  await choosePreview(page, isMobile ? "true" : "false");
  if (isMobile) await expectPreviewOfLectureSource(page);
  else await expect(page.locator("#slide-preview")).toBeHidden();

  await choosePreview(page, "auto");
  await expect(page.locator("#slide-preview")).toBeVisible({ visible: !isMobile });
});

test("the slide viewer opens from the preview and closes by button, F key and backdrop", async ({ page }) => {
  await openApp(page);
  await choosePreview(page, "true");
  await setFilter(page, "origin", "generated");
  await answer(page, "correct");
  const href = await expectPreviewOfLectureSource(page);
  const viewer = page.locator("#slide-viewer");
  const expand = page.locator("#expand-slide");

  await expect(expand).toBeVisible();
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
  await expectSnapshot(page, "slide-viewer.png", { fullPage: false });
  await page.locator("#close-slide-viewer").click();
  await expect(viewer).toBeHidden();

  await page.keyboard.press("f");
  await expect(viewer).toBeVisible();
  await page.keyboard.press("f");
  await expect(viewer).toBeHidden();

  await expand.click();
  await expect(viewer).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(viewer).toBeHidden();
});

test("practising with the slide marks the attempt as assisted", async ({ page }) => {
  await openApp(page);
  await choosePreview(page, "true");
  await setFilter(page, "origin", "generated");
  await page.locator("#question-title").focus();
  const helper = page.locator("#unknown-choice");
  await expect(page.locator("#unknown-label")).toHaveText("Practice with slide");
  await expect(helper).toHaveAttribute("aria-controls", "slide-preview");
  await expect(helper).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("5");
  await expect(page.locator("#slide-peek-tools")).toBeVisible();
  await expect(page.locator("#slide-peek-note")).toHaveText("No score. You’ll see this question again.");
  await expect(page.locator("#slide-preview")).toBeVisible();
  await expect(helper).toBeHidden();
  await expect(page.locator("#assisted-reveal")).toBeVisible();
  await expect(page.locator("#question-status")).toHaveText("Assisted");
  await expectSnapshot(page, "slide-peek.png");

  await page.locator("#hide-slide").click();
  await expect(page.locator("#slide-preview")).toBeHidden();
  await expect(page.locator("#unknown-label")).toHaveText("Show slide again");
  await expect(page.locator("#question-status")).toHaveText("Assisted");

  await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Practiced with slide");
  await expect(page.locator("#schedule")).toHaveText("Try it from memory after 10–15 other questions.");
  await expect(page.locator("#review-again")).toBeHidden();
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "Review 2 Dec"]);
  await expect(page.locator("#questions-done")).toHaveText(/^0\//);
});

test("question sources link to slide and exam-paper PDFs", async ({ page, request }) => {
  await openApp(page);
  await setFilter(page, "paper", "S24");
  await page.locator("#question-meta-toggle").click();
  await expect(page.locator("#exam-source-row")).toBeVisible();
  const links = page.locator("#question-meta a");
  const hrefs = await links.evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute("href") ?? ""));
  expect(hrefs.some(href => /^papers\/S24\.pdf#page=\d+$/.test(href))).toBe(true);
  for (const href of hrefs.filter(link => !link.startsWith("https:"))) {
    expect(href).toMatch(/^(slides|papers)\/[A-Za-z0-9_-]+\.pdf#page=\d+$/);
    const path = requireValue(href.split("#")[0], "course PDF path");
    const response = await request.head(`/${path}`);
    expect(response.status(), href).toBe(200);
  }
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
});

test("course PDFs and slide previews are served with HEAD and byte-range support", async ({ request }) => {
  const { bank } = await studyData();
  const pdfs = [...Object.values(bank.sourceFiles.slides), ...Object.values(bank.sourceFiles.papers)];
  expect(pdfs.length).toBeGreaterThan(0);
  for (const path of pdfs) {
    const head = await request.head(`/${path}`);
    expect(head.status(), path).toBe(200);
    expect(head.headers()["content-type"]).toBe("application/pdf");
    expect(head.headers()["accept-ranges"]).toBe("bytes");
    const size = Number(head.headers()["content-length"]);
    expect(size).toBeGreaterThan(0);

    const range = await request.get(`/${path}`, { headers: { Range: "bytes=0-4" } });
    expect(range.status(), path).toBe(206);
    expect(range.headers()["content-range"]).toBe(`bytes 0-4/${String(size)}`);
    expect((await range.body()).toString("latin1")).toBe("%PDF-");
  }

  const preview = await request.get("/slide-previews/L4-11.webp");
  expect(preview.status()).toBe(200);
  expect(preview.headers()["content-type"]).toBe("image/webp");
});
