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
  return true;
}

export function sameTranscriptPassage(left?: TranscriptPreview, right?: TranscriptPreview): boolean {
  if (!left || !right) return left === right;
  return (
    left.questionId === right.questionId &&
    left.file === right.file &&
    left.start === right.start &&
    left.end === right.end
  );
}

export interface TranscriptUi {
  render(reference?: TranscriptPreview, onShown?: (questionId: string) => void): void;
  bindEvents(): void;
}

interface TranscriptRequest {
  readonly reference: TranscriptPreview | undefined;
  readonly peek: boolean;
  readonly onShown: ((questionId: string) => void) | undefined;
}

export function createTranscriptPreview(dom: Dom): TranscriptUi {
  const cache: TranscriptCache = new Map();
  const panel = dom["transcript-preview"];
  const statusRow = dom["transcript-status-row"];
  const status = dom["transcript-status"];
  const retry = dom["retry-transcript"];
  let current: TranscriptRequest | undefined;

  const startLoad = (
    reference: TranscriptPreview,
    onShown?: (questionId: string) => void,
    restoreFocus = false
  ): void => {
    const request: TranscriptRequest = { reference, peek: onShown !== undefined, onShown };
    current = request;
    const doc = panel.ownerDocument;
    panel.hidden = true;
    panel.replaceChildren();
    statusRow.hidden = false;
    status.textContent = "Loading transcript…";
    retry.hidden = true;
    void loadTranscript(cache, reference.file).then(cues => {
      if (request !== current) return;
      const canRestoreFocus = restoreFocus && (doc.activeElement === doc.body || doc.activeElement === retry);
      if (renderTranscript(panel, cues, reference)) {
        statusRow.hidden = true;
        retry.hidden = true;
        panel.hidden = false;
        const highlight = panel.querySelector<HTMLElement>(".transcript-passage");
        if (highlight) panel.scrollTop = highlight.offsetTop - 8;
        if (canRestoreFocus) panel.focus();
        onShown?.(reference.questionId);
      } else {
        cache.delete(reference.file);
        status.textContent = "Transcript unavailable.";
        retry.hidden = false;
        if (canRestoreFocus) retry.focus();
      }
    });
  };

  return {
    render(reference?: TranscriptPreview, onShown?: (questionId: string) => void): void {
      const peek = onShown !== undefined;
      if (peek === current?.peek && sameTranscriptPassage(reference, current.reference)) return;
      if (!reference) {
        current = { reference: undefined, peek: false, onShown: undefined };
        panel.hidden = true;
        panel.replaceChildren();
        statusRow.hidden = true;
        retry.hidden = true;
        return;
      }
      startLoad(reference, onShown);
    },
    bindEvents(): void {
      retry.addEventListener("click", () => {
        if (!current?.reference || !panel.hidden) return;
        const restoreFocus = panel.ownerDocument.activeElement === retry;
        cache.delete(current.reference.file);
        startLoad(current.reference, current.onShown, restoreFocus);
      });
    }
  };
}
