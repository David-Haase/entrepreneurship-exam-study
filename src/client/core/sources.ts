import { sourcePath } from "./bank.ts";
import { adaptedOriginText, lectureDisplayName, originText, paperDisplayName, type CourseLabels } from "./labels.ts";
import type { Bank, Question } from "./types.ts";

export interface SourceLink {
  readonly label: string;
  readonly href: string;
}

export type LectureSource =
  { readonly kind: "link"; readonly link: SourceLink } | { readonly kind: "text"; readonly text: string };

export interface Citations {
  readonly origin: string;
  readonly lecture: LectureSource;
  readonly promptSlide: SourceLink | null;
  readonly additionalSlides: readonly SourceLink[];
  readonly examLabel: string;
  readonly examPage: SourceLink | null;
  readonly keyPage: SourceLink | null;
  readonly context: SourceLink | null;
}

export interface SlidePreviewAsset {
  readonly src: string;
  readonly alt: string;
}

type SourceBank = Pick<Bank, "lectureNames" | "sourceFiles">;

function slideLink(bank: SourceBank, lecture: number, page: number, label: string): SourceLink | null {
  const path = sourcePath(bank, "slides", lecture, `slides/L${String(lecture)}.pdf`);
  return path === null ? null : { label, href: `${path}#page=${String(page)}` };
}

function paperLink(bank: SourceBank, course: CourseLabels, paper: string, page: number): SourceLink | null {
  const path = sourcePath(bank, "papers", paper, `papers/${encodeURIComponent(paper)}.pdf`);
  if (path === null) return null;
  return {
    label: `${paperDisplayName(course, paper)}, PDF page ${String(page)}`,
    href: `${path}#page=${String(page)}`
  };
}

function resolveLectureSource(question: Question, bank: SourceBank, course: CourseLabels): LectureSource {
  const lecture = question.slideLecture ?? question.lecture;
  if (question.page) {
    const name = lectureDisplayName(bank, course, lecture);
    const label = question.slideTitle
      ? `${name} · ${question.slideTitle}`
      : `${name} · PDF page ${String(question.page)}`;
    const link = slideLink(bank, lecture, question.page, label);
    return link ? { kind: "link", link } : { kind: "text", text: label };
  }
  const fallback =
    question.lecture === 0
      ? "Historical exam material; no current deck page."
      : "No current lecture slide page recorded.";
  return { kind: "text", text: question.slideTitle || fallback };
}

function resolvePromptSlide(question: Question, bank: SourceBank, course: CourseLabels): SourceLink | null {
  const sourcePage = question.slideSourcePage;
  if (!sourcePage) return null;
  const lecture = question.slideLecture ?? question.lecture;
  const sourceLecture = question.slideSourceLecture ?? lecture;
  if (sourcePage === question.page && sourceLecture === lecture) return null;
  const label =
    question.slideSourceTitle || `${lectureDisplayName(bank, course, sourceLecture)} · PDF page ${String(sourcePage)}`;
  return slideLink(bank, sourceLecture, sourcePage, label);
}

function resolveAdditionalSlides(question: Question, bank: SourceBank, course: CourseLabels): readonly SourceLink[] {
  return (question.additionalSlideSources ?? []).flatMap(source => {
    const label =
      source.title || `${lectureDisplayName(bank, course, source.lecture)}, PDF page ${String(source.page)}`;
    const link = slideLink(bank, source.lecture, source.page, label);
    return link ? [link] : [];
  });
}

function resolveContext(question: Question): SourceLink | null {
  if (!question.contextUrl) return null;
  const video = /(?:youtube\.com|youtu\.be)/i.test(question.contextUrl);
  const label = question.contextTitle || (video ? "Watch the related video" : "Open related exercise");
  return { label, href: question.contextUrl };
}

export function resolveCitations(
  question: Question,
  bank: SourceBank,
  course: CourseLabels,
  adaptedExam: boolean
): Citations {
  const paper = question.kind === "original" ? question.paper : undefined;
  return {
    origin: adaptedExam ? adaptedOriginText(question, course) : originText(question, course),
    lecture: resolveLectureSource(question, bank, course),
    promptSlide: resolvePromptSlide(question, bank, course),
    additionalSlides: resolveAdditionalSlides(question, bank, course),
    examLabel: adaptedExam ? "Original exam page" : "Exam page",
    examPage: paper && question.examPage ? paperLink(bank, course, paper, question.examPage) : null,
    keyPage: paper && question.keyPage && !adaptedExam ? paperLink(bank, course, paper, question.keyPage) : null,
    context: resolveContext(question)
  };
}

export function primarySlide(citations: Citations): SourceLink | null {
  if (citations.lecture.kind === "link") return citations.lecture.link;
  if (citations.promptSlide) return citations.promptSlide;
  return citations.additionalSlides[0] ?? null;
}

export function slidePreviewAsset(href: string | null | undefined): SlidePreviewAsset | null {
  if (!href) return null;
  const match = /^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/.exec(href);
  if (!match?.[1] || !match[2]) return null;
  return { src: `slide-previews/${match[1]}-${match[2]}.webp`, alt: `Lecture slide ${match[2]}` };
}
