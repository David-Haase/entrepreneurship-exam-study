import { selectReferenceSlide } from "../../shared/reference-slide.ts";
import type { TranscriptReference } from "../../shared/transcript.ts";
import { sourcePath } from "./bank.ts";
import {
  adaptedOriginText,
  lectureDisplayName,
  originText,
  paperDisplayName,
  type AssistedSource,
  type CourseLabels
} from "./labels.ts";
import type { Question } from "./types.ts";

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
  readonly transcript?: TranscriptReference;
}

export interface SlidePreviewAsset {
  readonly src: string;
  readonly alt: string;
}

type CourseSources = Pick<CourseLabels, "lectureNames" | "paperNames" | "sourceFiles">;

function slideLink(course: CourseSources, lecture: number, page: number, label: string): SourceLink | null {
  const path = sourcePath(course, "slides", lecture, `slides/L${String(lecture)}.pdf`);
  return path === null ? null : { label, href: `${path}#page=${String(page)}` };
}

function paperLink(course: CourseSources, paper: string, page: number): SourceLink | null {
  const path = sourcePath(course, "papers", paper, `papers/${encodeURIComponent(paper)}.pdf`);
  if (path === null) return null;
  return {
    label: `${paperDisplayName(course, paper)}, PDF page ${String(page)}`,
    href: `${path}#page=${String(page)}`
  };
}

function resolveLectureSource(question: Question, course: CourseSources): LectureSource {
  const lecture = question.slideLecture ?? question.lecture;
  if (question.page) {
    const name = lectureDisplayName(course, lecture);
    const label = question.slideTitle
      ? `${name} · ${question.slideTitle}`
      : `${name} · PDF page ${String(question.page)}`;
    const link = slideLink(course, lecture, question.page, label);
    return link ? { kind: "link", link } : { kind: "text", text: label };
  }
  const fallback =
    question.lecture === 0 && Object.hasOwn(course.lectureNames, "0")
      ? `${lectureDisplayName(course, 0)}; no current deck page.`
      : "No current lecture slide page recorded.";
  return { kind: "text", text: question.slideTitle || fallback };
}

function resolvePromptSlide(question: Question, course: CourseSources): SourceLink | null {
  const sourcePage = question.slideSourcePage;
  if (!sourcePage) return null;
  const lecture = question.slideLecture ?? question.lecture;
  const sourceLecture = question.slideSourceLecture ?? lecture;
  if (sourcePage === question.page && sourceLecture === lecture) return null;
  const label =
    question.slideSourceTitle || `${lectureDisplayName(course, sourceLecture)} · PDF page ${String(sourcePage)}`;
  return slideLink(course, sourceLecture, sourcePage, label);
}

function resolveAdditionalSlides(question: Question, course: CourseSources): readonly SourceLink[] {
  return (question.additionalSlideSources ?? []).flatMap(source => {
    const label = source.title || `${lectureDisplayName(course, source.lecture)}, PDF page ${String(source.page)}`;
    const link = slideLink(course, source.lecture, source.page, label);
    return link ? [link] : [];
  });
}

function resolveContext(question: Question): SourceLink | null {
  if (!question.contextUrl) return null;
  const video = /(?:youtube\.com|youtu\.be)/i.test(question.contextUrl);
  const label = question.contextTitle || (video ? "Watch the related video" : "Open related exercise");
  return { label, href: question.contextUrl };
}

function resolveTranscript(question: Question, course: Pick<CourseLabels, "sourceFiles">): TranscriptReference | null {
  const file = course.sourceFiles.transcripts?.[String(question.lecture)];
  return question.transcript && file ? { file, ...question.transcript } : null;
}

export function hasTranscriptSource(question: Question, course: Pick<CourseLabels, "sourceFiles">): boolean {
  return resolveTranscript(question, course) !== null;
}

export function assistedSourceFor(question: Question, course: Pick<CourseLabels, "sourceFiles">): AssistedSource {
  return hasTranscriptSource(question, course) ? "transcript" : "slide";
}

export function resolveCitations(question: Question, course: CourseSources, adaptedExam: boolean): Citations {
  const paper = question.kind === "original" ? question.paper : undefined;
  const transcript = resolveTranscript(question, course);
  return {
    origin: adaptedExam ? adaptedOriginText(question, course) : originText(question, course),
    lecture: resolveLectureSource(question, course),
    promptSlide: resolvePromptSlide(question, course),
    additionalSlides: resolveAdditionalSlides(question, course),
    examLabel: adaptedExam ? "Original exam page" : "Exam page",
    examPage: paper && question.examPage ? paperLink(course, paper, question.examPage) : null,
    keyPage: paper && question.keyPage && !adaptedExam ? paperLink(course, paper, question.keyPage) : null,
    context: resolveContext(question),
    ...(transcript && { transcript })
  };
}

export function primarySlide(citations: Citations): SourceLink | null {
  return selectReferenceSlide({
    lecture: citations.lecture.kind === "link" ? citations.lecture.link : null,
    prompt: citations.promptSlide,
    additional: citations.additionalSlides
  });
}

export function previewSourceKind(citations: Citations): AssistedSource | null {
  if (citations.transcript !== undefined) return "transcript";
  return primarySlide(citations) !== null ? "slide" : null;
}

export function slidePreviewAsset(href: string | null | undefined): SlidePreviewAsset | null {
  if (!href) return null;
  const match = /^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/.exec(href);
  if (!match?.[1] || !match[2]) return null;
  return { src: `slide-previews/${match[1]}-${match[2]}.webp`, alt: `Lecture slide ${match[2]}` };
}
