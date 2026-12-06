import type { SlidePreviewView } from "../../core/card-controls.ts";
import type { SlidePreviewAsset } from "../../core/sources.ts";
import type { Dom } from "../dom.ts";
import { createTranscriptPreview, sameTranscriptPassage, type TranscriptUi } from "./transcript.ts";

export interface SlideViewerRequest {
  readonly href: string;
  readonly title: string;
  readonly asset: SlidePreviewAsset | null;
  readonly ratio?: number;
}

export interface SlideUi {
  renderPreview(preview: SlidePreviewView): void;
  hidePreview(): void;
  openViewer(slide: SlideViewerRequest): void;
  expandCurrent(): void;
  closeViewer(): void;
  isViewerOpen(): boolean;
  isExpandable(): boolean;
  bindEvents(): void;
}

interface SlideState {
  readonly dom: Dom;
  readonly transcript: TranscriptUi;
  readonly onTranscriptPeekShown: (questionId: string) => void;
  preview: SlidePreviewView;
  manualTranscriptOpen: boolean;
  pressOnBackdrop: boolean;
}

const hiddenPreview: SlidePreviewView = {
  visible: false,
  peekOpen: false,
  withSlidePreviewClass: false,
  source: null,
  asset: null,
  peekNote: ""
};

function openViewer(dom: Dom, slide: SlideViewerRequest): void {
  const viewer = dom["slide-viewer"];
  if (!slide.asset || viewer.open) return;
  const image = dom["slide-viewer-image"];
  const safeRatio = slide.ratio && Number.isFinite(slide.ratio) ? slide.ratio : 4 / 3;
  viewer.style.setProperty("--slide-ratio", String(safeRatio));
  dom["slide-viewer-title"].textContent = slide.title;
  dom["slide-viewer-pdf"].href = slide.href;
  dom["slide-viewer-error"].hidden = true;
  image.hidden = false;
  image.alt = slide.asset.alt;
  image.src = slide.asset.src;
  viewer.showModal();
}

function updatePreviewImage(dom: Dom, preview: SlidePreviewView): void {
  const image = dom["slide-preview-image"];
  const expand = dom["expand-slide"];
  if (!preview.source) {
    image.removeAttribute("src");
    expand.hidden = true;
    dom["slide-preview-unavailable"].hidden = true;
    return;
  }
  const label = dom["slide-preview-label"];
  label.textContent = preview.source.label;
  label.title = preview.source.label;
  dom["slide-preview-link"].href = preview.source.href;
  dom["slide-preview-image-link"].href = preview.source.href;
  if (!preview.asset) {
    image.removeAttribute("src");
    image.hidden = true;
  } else if (image.getAttribute("src") !== preview.asset.src) {
    image.hidden = false;
    image.alt = preview.asset.alt;
    image.src = preview.asset.src;
  }
  expand.hidden = dom["slide-preview"].hidden || image.hidden;
  dom["slide-preview-unavailable"].hidden = !image.hidden;
}

function renderTranscriptControls(state: SlideState, visible: boolean): void {
  const { dom, preview, manualTranscriptOpen } = state;
  const transcript = visible ? preview.transcript : undefined;
  dom["toggle-transcript"].hidden = preview.transcript === undefined || preview.visible;
  dom["toggle-transcript"].textContent = manualTranscriptOpen ? "Hide transcript" : "Show transcript";
  dom["toggle-transcript"].setAttribute("aria-expanded", String(manualTranscriptOpen));
  dom["hide-slide"].textContent = transcript ? "Hide transcript" : "Hide slide";
  dom["slide-preview-link"].hidden = transcript !== undefined;
  dom["slide-preview-media"].hidden = transcript !== undefined;
  if (transcript) {
    dom["slide-preview-label"].textContent = "Recording transcript";
    dom["slide-preview-label"].removeAttribute("title");
  }
  const note = dom["slide-peek-note"];
  state.transcript.render(
    transcript,
    preview.peekOpen
      ? questionId => {
          note.hidden = false;
          state.onTranscriptPeekShown(questionId);
        }
      : undefined
  );
  note.hidden = transcript !== undefined && dom["transcript-preview"].hidden;
}

function renderPreview(state: SlideState): void {
  const { dom, preview, manualTranscriptOpen } = state;
  const figure = dom["slide-preview"];
  const viewer = dom["slide-viewer"];
  figure.hidden = !(preview.visible || manualTranscriptOpen);
  if (
    viewer.open &&
    !dom["quick-tour"].open &&
    (figure.hidden || preview.source?.href !== dom["slide-viewer-pdf"].getAttribute("href"))
  ) {
    viewer.close();
  }
  dom["question-form"].classList.toggle("with-slide-preview", preview.withSlidePreviewClass || manualTranscriptOpen);
  dom["question-form"].classList.toggle("slide-peek-open", preview.peekOpen);
  dom["slide-peek-tools"].hidden = !preview.peekOpen;
  if (preview.peekNote) dom["slide-peek-note"].textContent = preview.peekNote;
  updatePreviewImage(dom, preview);
  renderTranscriptControls(state, !figure.hidden);
}

function expandCurrent(state: SlideState): void {
  const {
    dom,
    preview: { source, asset }
  } = state;
  if (dom["expand-slide"].hidden || !source || !asset) return;
  const image = dom["slide-preview-image"];
  const ratio = image.naturalHeight ? image.naturalWidth / image.naturalHeight : undefined;
  openViewer(dom, {
    href: source.href,
    title: source.label,
    asset,
    ...(ratio !== undefined && { ratio })
  });
}

function bindEvents(state: SlideState): void {
  const { dom } = state;
  const previewImage = dom["slide-preview-image"];
  const viewer = dom["slide-viewer"];
  const viewerImage = dom["slide-viewer-image"];
  previewImage.addEventListener("error", () => {
    if (!previewImage.hasAttribute("src")) return;
    previewImage.hidden = true;
    dom["expand-slide"].hidden = true;
    dom["slide-preview-unavailable"].hidden = false;
  });
  dom["expand-slide"].addEventListener("click", () => {
    expandCurrent(state);
  });
  dom["toggle-transcript"].addEventListener("click", () => {
    state.manualTranscriptOpen = !state.manualTranscriptOpen;
    renderPreview(state);
  });
  state.transcript.bindEvents();
  viewerImage.addEventListener("load", () => {
    if (viewerImage.naturalHeight) {
      viewer.style.setProperty("--slide-ratio", String(viewerImage.naturalWidth / viewerImage.naturalHeight));
    }
  });
  viewerImage.addEventListener("error", () => {
    viewerImage.hidden = true;
    dom["slide-viewer-error"].hidden = false;
  });
  dom["close-slide-viewer"].addEventListener("click", () => {
    viewer.close();
  });
  viewer.addEventListener("pointerdown", event => {
    state.pressOnBackdrop = event.target === viewer;
  });
  viewer.addEventListener("click", event => {
    if (state.pressOnBackdrop && event.target === viewer) viewer.close();
  });
}

export function createSlideUi(dom: Dom, onTranscriptPeekShown: (questionId: string) => void): SlideUi {
  const state: SlideState = {
    dom,
    transcript: createTranscriptPreview(dom),
    onTranscriptPeekShown,
    preview: hiddenPreview,
    manualTranscriptOpen: false,
    pressOnBackdrop: false
  };
  return {
    renderPreview: preview => {
      state.manualTranscriptOpen &&=
        !preview.peekOpen && sameTranscriptPassage(preview.transcript, state.preview.transcript);
      state.preview = preview;
      renderPreview(state);
    },
    hidePreview: () => {
      state.preview = hiddenPreview;
      state.manualTranscriptOpen = false;
      renderPreview(state);
    },
    openViewer: slide => {
      openViewer(dom, slide);
    },
    expandCurrent: () => {
      expandCurrent(state);
    },
    closeViewer: () => {
      if (dom["slide-viewer"].open) dom["slide-viewer"].close();
    },
    isViewerOpen: () => dom["slide-viewer"].open,
    isExpandable: () => !dom["expand-slide"].hidden,
    bindEvents: () => {
      bindEvents(state);
    }
  };
}
