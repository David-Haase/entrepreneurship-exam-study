import {
  formatTranscriptTime,
  parseTranscript,
  type TranscriptCue,
  type TranscriptReference
} from "../../../shared/transcript.ts";
import type { TranscriptPreview } from "../../core/card-controls.ts";
import { fetchText } from "../../state/http.ts";
import type { Dom } from "../dom.ts";

type TranscriptCache = Map<string, Promise<readonly TranscriptCue[]>>;

async function fetchTranscript(file: string): Promise<readonly TranscriptCue[]> {
  const response = await fetchText(file);
  return response.ok ? parseTranscript(response.value) : [];
}

function loadTranscript(cache: TranscriptCache, file: string): Promise<readonly TranscriptCue[]> {
  const saved = cache.get(file);
  if (saved) return saved;
  const request = fetchTranscript(file).then(cues => {
    if (!cues.length) cache.delete(file);
    return cues;
  });
  cache.set(file, request);
  return request;
}

function paragraphs(doc: Document, cues: readonly TranscriptCue[]): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  let paragraph: HTMLParagraphElement | null = null;
  let start = 0;
  for (const cue of cues) {
    if (paragraph && cue.start - start < 25) {
      paragraph.append(" ", cue.text);
    } else {
      paragraph = doc.createElement("p");
      paragraph.textContent = cue.text;
      fragment.append(paragraph);
      start = cue.start;
    }
  }
  return fragment;
}

function renderTranscript(panel: HTMLElement, cues: readonly TranscriptCue[], reference: TranscriptReference): boolean {
  const first = cues.findIndex(cue => cue.end > reference.start && cue.start < reference.end);
  if (first < 0) return false;
  const after = cues.findIndex(cue => cue.start >= reference.end);
  const end = after < 0 ? cues.length : after;
  const doc = panel.ownerDocument;
  const highlight = doc.createElement("section");
  highlight.className = "transcript-passage";
  highlight.setAttribute("aria-labelledby", "transcript-range");
  const label = doc.createElement("h3");
  label.id = "transcript-range";
  label.textContent = `Cited passage · ${formatTranscriptTime(reference.start)}–${formatTranscriptTime(reference.end)}`;
  highlight.append(label, paragraphs(doc, cues.slice(first, end)));
  panel.replaceChildren(paragraphs(doc, cues.slice(0, first)), highlight, paragraphs(doc, cues.slice(end)));
  panel.hidden = false;
  panel.scrollTop = highlight.offsetTop - 8;
  return true;
}

function samePassage(left?: TranscriptPreview, right?: TranscriptPreview): boolean {
  if (!left || !right) return left === right;
  return (
    left.questionId === right.questionId &&
    left.file === right.file &&
    left.start === right.start &&
    left.end === right.end
  );
}

export function createTranscriptPreview(dom: Dom) {
  const cache: TranscriptCache = new Map();
  const panel = dom["transcript-preview"];
  const status = dom["transcript-status"];
  let current: { reference: TranscriptPreview | undefined; peek: boolean } | undefined;
  return (reference?: TranscriptPreview, onShown?: (questionId: string) => void): void => {
    const peek = onShown !== undefined;
    if (peek === current?.peek && samePassage(reference, current.reference)) return;
    const request = { reference, peek };
    current = request;
    panel.hidden = true;
    panel.replaceChildren();
    status.hidden = reference === undefined;
    if (!reference) return;
    status.textContent = "Loading transcript…";
    void loadTranscript(cache, reference.file).then(cues => {
      if (request !== current) return;
      status.hidden = renderTranscript(panel, cues, reference);
      if (status.hidden) onShown?.(reference.questionId);
      else status.textContent = "Transcript unavailable.";
    });
  };
}
