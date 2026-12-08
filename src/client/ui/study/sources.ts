import type { Citations, SourceLink } from "../../core/sources.ts";
import type { Dom } from "../dom.ts";

export function makeSourceLink(doc: Document, source: SourceLink): HTMLAnchorElement {
  const link = doc.createElement("a");
  link.className = "source-link";
  link.href = source.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = source.label;
  return link;
}

function renderOptionalLink(row: HTMLElement, container: HTMLElement, source: SourceLink | null): void {
  row.hidden = source === null;
  if (source) container.replaceChildren(makeSourceLink(container.ownerDocument, source));
  else container.replaceChildren();
}

function renderAdditionalSlides(dom: Dom, sources: readonly SourceLink[]): void {
  const container = dom["additional-source"];
  const doc = container.ownerDocument;
  container.replaceChildren();
  for (const [index, source] of sources.entries()) {
    if (index) container.append(doc.createTextNode(" · "));
    container.append(makeSourceLink(doc, source));
  }
  dom["additional-source-row"].hidden = sources.length === 0;
}

export function renderCitations(dom: Dom, citations: Citations): void {
  dom.origin.textContent = citations.origin;
  const lectureCell = dom["lecture-source"];
  if (citations.lecture.kind === "link") {
    lectureCell.replaceChildren(makeSourceLink(lectureCell.ownerDocument, citations.lecture.link));
  } else {
    lectureCell.textContent = citations.lecture.text;
  }
  renderOptionalLink(dom["prompt-source-row"], dom["prompt-source"], citations.promptSlide);
  renderAdditionalSlides(dom, citations.additionalSlides);
  dom["exam-source-label"].textContent = citations.examLabel;
  renderOptionalLink(dom["exam-source-row"], dom["exam-source"], citations.examPage);
  renderOptionalLink(dom["key-source-row"], dom["key-source"], citations.keyPage);
  renderOptionalLink(dom["context-source-row"], dom["context-source"], citations.context);
}
