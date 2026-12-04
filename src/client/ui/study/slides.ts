import type { SlidePreviewView } from "../../core/card-controls.ts";
import type { SlidePreviewAsset, SourceLink } from "../../core/sources.ts";
import type { Dom } from "../dom.ts";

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
  source: SourceLink | null;
  asset: SlidePreviewAsset | null;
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

function positionPreviewFigure(dom: Dom, peekOpen: boolean): void {
  const figure = dom["slide-preview"];
  if (peekOpen) {
    if (figure.nextElementSibling !== dom["question-inputs"]) dom["question-inputs"].before(figure);
  } else if (figure !== dom["question-form"].lastElementChild) {
    dom["question-form"].append(figure);
  }
}

function updatePreviewImage(dom: Dom, preview: SlidePreviewView): void {
  const image = dom["slide-preview-image"];
  const expand = dom["expand-slide"];
  if (!preview.source) {
    image.removeAttribute("src");
    expand.hidden = true;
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

function renderPreview(state: SlideState, preview: SlidePreviewView): void {
  const { dom } = state;
  state.source = preview.source;
  state.asset = preview.asset;
  const figure = dom["slide-preview"];
  const viewer = dom["slide-viewer"];
  figure.hidden = !preview.visible;
  if (
    viewer.open &&
    !dom["quick-tour"].open &&
    (figure.hidden || preview.source?.href !== dom["slide-viewer-pdf"].getAttribute("href"))
  ) {
    viewer.close();
  }
  dom["question-form"].classList.toggle("with-slide-preview", preview.withSlidePreviewClass);
  dom["question-form"].classList.toggle("slide-peek-open", preview.peekOpen);
  dom["slide-peek-tools"].hidden = !preview.peekOpen;
  if (preview.peekNote) dom["slide-peek-note"].textContent = preview.peekNote;
  positionPreviewFigure(dom, preview.peekOpen);
  updatePreviewImage(dom, preview);
}

function expandCurrent(state: SlideState): void {
  const { dom, source, asset } = state;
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

export function createSlideUi(dom: Dom): SlideUi {
  const state: SlideState = { dom, source: null, asset: null, pressOnBackdrop: false };
  return {
    renderPreview: preview => {
      renderPreview(state, preview);
    },
    hidePreview: () => {
      renderPreview(state, hiddenPreview);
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
