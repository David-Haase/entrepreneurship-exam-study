import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import test from "node:test";
import { coursePaths, loadCourse } from "../../scripts/lib/course.ts";
import {
  primarySlide,
  resolveCitations,
  slidePreviewAsset,
  type Citations,
  type SourceLink
} from "../../src/client/core/sources.ts";
import type { CourseMeta } from "../../src/shared/course.ts";
import type { Question } from "../../src/client/core/types.ts";

type CitationPages = Map<string, Map<number, Set<string>>>;

function addPdfPage(pages: CitationPages, label: string, href: string): void {
  const match = /^(.*\.pdf)#page=([1-9]\d*)$/.exec(href);
  assert.ok(match?.[1] && match[2], `${label} has an invalid PDF page link: ${href}`);
  const file = match[1];
  assert.match(file, /^(?:slides|papers)\/[A-Za-z0-9_-]+\.pdf$/, `${label} has an invalid PDF path: ${file}`);
  const page = Number(match[2]);
  const byPage = pages.get(file) ?? new Map<number, Set<string>>();
  const labels = byPage.get(page) ?? new Set<string>();
  labels.add(label);
  byPage.set(page, labels);
  pages.set(file, byPage);
}

function citationLinks(citations: Citations): SourceLink[] {
  return [
    citations.lecture.kind === "link" ? citations.lecture.link : null,
    citations.promptSlide,
    ...citations.additionalSlides,
    citations.examPage,
    citations.keyPage
  ].filter((link): link is SourceLink => link !== null);
}

function expectedSlideHref(course: CourseMeta, lecture: number, page: number): string {
  const file = course.sourceFiles.slides[String(lecture)] || `slides/L${String(lecture)}.pdf`;
  return `${file}#page=${String(page)}`;
}

function assertQuestionPageResolves(question: Question, citations: Citations, course: CourseMeta): void {
  if (question.page === null) return;
  assert.equal(citations.lecture.kind, "link", `${question.id} records a page without a browser slide link`);
  assert.equal(
    citations.lecture.link.href,
    expectedSlideHref(course, question.slideLecture ?? question.lecture, question.page)
  );
}

function assertPromptSlideResolves(question: Question, citations: Citations, course: CourseMeta): void {
  const lecture = question.slideLecture ?? question.lecture;
  const sourceLecture = question.slideSourceLecture ?? lecture;
  const sourcePage = question.slideSourcePage;
  const duplicatePrompt = sourcePage === question.page && sourceLecture === lecture;
  if (sourcePage === undefined || sourcePage === null || duplicatePrompt) return;
  assert.equal(
    citations.promptSlide?.href,
    expectedSlideHref(course, sourceLecture, sourcePage),
    `${question.id} records a prompt slide that the browser did not resolve`
  );
}

function assertAdditionalSlidesResolve(question: Question, citations: Citations, course: CourseMeta): void {
  const additional = question.additionalSlideSources ?? [];
  assert.equal(
    citations.additionalSlides.length,
    additional.length,
    `${question.id} has an unresolved additional slide`
  );
  for (const [index, source] of additional.entries()) {
    assert.equal(
      citations.additionalSlides[index]?.href,
      expectedSlideHref(course, source.lecture, source.page),
      `${question.id} has an unresolved additional slide ${String(index + 1)}`
    );
  }
}

function assertQuestionSlideLinksResolve(question: Question, citations: Citations, course: CourseMeta): void {
  assertQuestionPageResolves(question, citations, course);
  assertPromptSlideResolves(question, citations, course);
  assertAdditionalSlidesResolve(question, citations, course);
}

function assertPrimaryPreviewExists(questionId: string, href: string, publicDir: string): void {
  const preview = slidePreviewAsset(href);
  assert.ok(preview, `${questionId} primary slide has no browser preview path: ${href}`);
  assert.ok(existsSync(path.join(publicDir, preview.src)), `${questionId} preview is missing: ${preview.src}`);
}

function assertPagesInRange(file: string, pageCount: number, references: Map<number, Set<string>>): void {
  for (const [page, labels] of references) {
    assert.ok(
      page <= pageCount,
      `${[...labels].join(", ")} points to ${file} page ${String(page)}, but it has ${String(pageCount)} pages`
    );
  }
}

async function assertPdfPagesExist(
  pdfium: PDFiumLibrary,
  publicDir: string,
  file: string,
  references: Map<number, Set<string>>
): Promise<void> {
  const filePath = path.join(publicDir, file);
  assert.ok(existsSync(filePath), `browser-resolved PDF is missing: ${file}`);
  const document = await pdfium.loadDocument(readFileSync(filePath));
  try {
    assertPagesInRange(file, document.getPageCount(), references);
  } finally {
    document.destroy();
  }
}

test("browser-resolved question PDF citations exist, stay in page range, and have primary previews", async () => {
  const course = loadCourse();
  const { publicDir } = coursePaths();
  const pages: CitationPages = new Map();

  for (const question of course.bank.questions) {
    const citations = resolveCitations(question, course.meta, false);
    // A null page is an intentional text-only lecture reference; only recorded pages must resolve to a deck.
    assertQuestionSlideLinksResolve(question, citations, course.meta);
    for (const link of citationLinks(citations)) addPdfPage(pages, `${question.id}: ${link.label}`, link.href);
    const primary = primarySlide(citations);
    if (primary) assertPrimaryPreviewExists(question.id, primary.href, publicDir);
  }
  addPdfPage(pages, `tour slide: ${course.meta.tour.slide.title}`, course.meta.tour.slide.href);

  const pdfium = await PDFiumLibrary.init();
  try {
    for (const [file, references] of pages) await assertPdfPagesExist(pdfium, publicDir, file, references);
  } finally {
    pdfium.destroy();
  }
});
