import { selectEmptyView, selectSlidePreview } from "../../core/card-controls.ts";
import { selectCardStats, selectCardView, type CardView } from "../../core/card-view.ts";
import type { CourseLabels } from "../../core/labels.ts";
import { currentKey } from "../../core/queue.ts";
import type { ActiveCard } from "../../core/session.ts";
import type { CardContext, FocusTarget } from "../../core/types.ts";
import type { StudyProgressView } from "../../state/study-controller.ts";
import type { Dom } from "../dom.ts";
import type { RenderView, Screen } from "../screen.ts";
import {
  renderCard,
  renderCardStats,
  renderChoiceShortcuts,
  renderControlShortcuts,
  renderDefaultControlShortcuts,
  renderEmpty,
  renderGlobalShortcuts
} from "./card.ts";
import { clearFeedback } from "./feedback.ts";
import type { SlideUi } from "./slides.ts";

export interface StudyCardHost {
  showCard(card: ActiveCard, view: RenderView): CardView;
  hideCard(): void;
  updateStats(view: StudyProgressView): boolean;
  refreshSlidePreview(autoSlidePreview: boolean): void;
  refreshShortcuts(enabled: boolean): void;
  currentCard(): CardView | null;
}

interface MountedCard {
  readonly card: ActiveCard;
  view: RenderView;
  cardView: CardView;
}

interface HostState {
  readonly dom: Dom;
  readonly slides: SlideUi;
  readonly course: CourseLabels;
  mounted: MountedCard | null;
}

function sameUnansweredChoices(previous: CardView | null, next: CardView): boolean {
  if (!previous || previous.answered || next.answered) return false;
  if (previous.questionId !== next.questionId || previous.choicesHidden !== next.choicesHidden) return false;
  if (previous.choices.length !== next.choices.length) return false;
  return previous.choices.every((item, index) => {
    const candidate = next.choices[index];
    return (
      candidate !== undefined &&
      item.index === candidate.index &&
      item.position === candidate.position &&
      item.keyLabel === candidate.keyLabel &&
      item.text === candidate.text &&
      item.state === candidate.state &&
      item.statusLabel === candidate.statusLabel
    );
  });
}

function showCard(state: HostState, card: ActiveCard, view: RenderView): CardView {
  const previous = state.mounted?.cardView ?? null;
  const cardView = selectCardView(card, {
    bank: view.bank,
    study: view.study,
    course: state.course,
    shortcuts: view.shortcuts,
    autoSlidePreview: view.autoSlidePreview
  });
  state.mounted = { card, view, cardView };
  state.dom["question-view"].hidden = false;
  renderCard(state.dom, cardView, state.slides, sameUnansweredChoices(previous, cardView));
  return cardView;
}

function hideCard(state: HostState): void {
  state.mounted = null;
  state.dom["question-view"].hidden = true;
  clearFeedback(state.dom);
  state.slides.hidePreview();
}

function updateStats(state: HostState, view: StudyProgressView): boolean {
  if (!state.mounted || state.mounted.cardView.isHistory) return false;
  const mode = view.study.mode;
  if (mode !== "practice" && mode !== "parked") return false;
  const session = view.study.sessions[currentKey(view.study, view.bank)];
  const entry = session?.items[session.index];
  const question = entry ? view.bank.byId.get(entry.id) : undefined;
  if (session && entry && question) {
    const context: CardContext = { kind: "session", mode, session, entry };
    renderCardStats(state.dom, selectCardStats(question, context, view.study));
  }
  return true;
}

function refreshSlidePreview(state: HostState, autoSlidePreview: boolean): void {
  state.dom.quiz.ownerDocument.body.classList.toggle("slide-preview-enabled", autoSlidePreview);
  if (!state.mounted) {
    state.slides.hidePreview();
    return;
  }
  const { card, view, cardView } = state.mounted;
  const preview = selectSlidePreview(card, cardView.citations, autoSlidePreview);
  state.mounted.view = { ...view, autoSlidePreview };
  state.mounted.cardView = { ...cardView, slidePreview: preview };
  state.slides.renderPreview(preview);
}

function refreshShortcuts(state: HostState, enabled: boolean): void {
  renderGlobalShortcuts(state.dom, enabled);
  if (!state.mounted) {
    renderDefaultControlShortcuts(state.dom, enabled);
    return;
  }
  const { card, view } = state.mounted;
  const nextView: RenderView = { ...view, shortcuts: enabled };
  const cardView = selectCardView(card, {
    bank: nextView.bank,
    study: nextView.study,
    course: state.course,
    shortcuts: enabled,
    autoSlidePreview: nextView.autoSlidePreview
  });
  state.mounted.view = nextView;
  state.mounted.cardView = cardView;
  renderControlShortcuts(state.dom, cardView.controls);
  renderChoiceShortcuts(state.dom, cardView.choices);
}

export function createStudyCardHost(dom: Dom, slides: SlideUi, course: CourseLabels): StudyCardHost {
  const state: HostState = { dom, slides, course, mounted: null };
  return {
    showCard: (card, view) => showCard(state, card, view),
    hideCard: () => {
      hideCard(state);
    },
    updateStats: view => updateStats(state, view),
    refreshSlidePreview: auto => {
      refreshSlidePreview(state, auto);
    },
    refreshShortcuts: enabled => {
      refreshShortcuts(state, enabled);
    },
    currentCard: () => state.mounted?.cardView ?? null
  };
}

function restorePracticeFocus(
  dom: Dom,
  previous: { readonly inStudy: boolean; readonly cardChanged: boolean },
  focus?: FocusTarget
): void {
  const card = dom["question-view"];
  const visible = card.hidden ? dom["empty-view"] : card;
  const active = card.ownerDocument.activeElement;
  const focusWasLost = !visible.contains(active) || (active === dom["empty-action"] && dom["empty-action"].hidden);
  const target = focus ?? (previous.inStudy && (previous.cardChanged || focusWasLost) ? "question-title" : undefined);
  if (target) dom[card.hidden ? "empty-title" : target].focus();
}

export function createPracticeScreen(dom: Dom, host: StudyCardHost): Screen {
  return {
    render(view: RenderView, focus?: FocusTarget) {
      dom["parked-actions"].hidden = true;
      const card = dom["question-view"];
      const empty = dom["empty-view"];
      const active = card.ownerDocument.activeElement;
      const previous = {
        inStudy: card.contains(active) || empty.contains(active),
        cardChanged: host.currentCard()?.questionId !== view.card?.canonical.id
      };
      if (view.card) {
        empty.hidden = true;
        host.showCard(view.card, view);
      } else {
        host.hideCard();
        empty.hidden = false;
        renderEmpty(dom, selectEmptyView(view.bank, view.study, view.reviewsPaused));
      }
      restorePracticeFocus(dom, previous, focus);
    },
    hide() {
      dom["empty-view"].hidden = true;
    },
    focusTarget: () => (host.currentCard() ? dom["question-title"] : dom["empty-title"]),
    updateProgress(view) {
      return host.updateStats(view);
    }
  };
}
