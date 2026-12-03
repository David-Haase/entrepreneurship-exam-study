import "./styles/fonts.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/question.css";
import "./styles/slides.css";
import "./styles/feedback.css";
import "./styles/progress.css";
import "./styles/accessibility.css";
import "./styles/settings.css";
import "./styles/tour.css";
import "./styles/responsive.css";
import { parseJson } from "../shared/decode.ts";
import { decodeBank } from "./core/bank-schema.ts";
import { noVariants, questionFormat } from "./core/bank.ts";
import { sampleQuestion, shuffleOptionOrder } from "./core/card.ts";
import { calendarDate, localDay as dayOf, shortDayFormatter, timeFormatter, weekdayFormatter } from "./core/dates.ts";
import {
  examCaption,
  historyResultLabel,
  lectureDisplayName,
  lectureFilterLabel,
  originText,
  paperFilterLabel,
  recallAccuracy,
  studyTotalsDetail
} from "./core/labels.ts";
import { compareLectures, lecturePage, scopedQuestions } from "./core/queue.ts";
import {
  defaultReviewSettings,
  hadIncorrectAnswer,
  intervals,
  nextStamp,
  recallTrendDays,
  reviewDaysLimit
} from "./core/records.ts";
import { isUnseen, progressStatus, reviewRequested, studyTotals } from "./core/scheduling.ts";
import { createHistoryCard } from "./core/session.ts";
import { slidePreviewAsset } from "./core/sources.ts";
import { createBankLoader } from "./state/bank-loader.ts";
import { systemClock } from "./state/clock.ts";
import { createDeviceKey } from "./state/device-key.ts";
import { browserHttp } from "./state/http.ts";
import { createPreferences } from "./state/preferences.ts";
import { createProgressStore } from "./state/progress-store.ts";
import { createWriterId, cryptoRandom, random } from "./state/random.ts";
import { browserStorage } from "./state/storage.ts";
import { classifyStorageChange, storageKeys } from "./state/storage-keys.ts";
import { createStudyController } from "./state/study-controller.ts";
import { createSyncClient } from "./state/sync.ts";
import { collectDom, queryAll } from "./ui/dom.ts";
import { createRenderLoop } from "./ui/render-loop.ts";
import { mountStudyEvents } from "./ui/study/events.ts";
import { createPracticeScreen, createStudyCardHost } from "./ui/study/screen.ts";
import { createSlideUi } from "./ui/study/slides.ts";
import course from "virtual:course";

const elements = collectDom(document);
const modeButtons = queryAll(document, "[data-mode]", HTMLButtonElement);
const activityTypes = {
  new: { label: "New", color: "#90d5ff" },
  recall: { label: "Recall", color: "#c5afff" },
  retry: { label: "Retry", color: "#f7bd83" }
};
const chartViewTitles = {
  today: "Accuracy today",
  week: "Recall over the last 7 days",
  activity: "Study activity over the last 7 days"
};
const narrowScreen = window.matchMedia("(max-width: 47rem)");
const desktopSlideScreen = window.matchMedia("(min-width: 64rem)");
const embeddedBank = decodeEmbeddedBank(elements.questions.textContent);
const pageUrl = () => window.location.href;
const platform = browserStorage();
const keys = storageKeys("tum-entrepreneurship", embeddedBank.id);
const preferences = createPreferences(platform.local, keys);
const device = createDeviceKey(platform.local, keys, cryptoRandom);
const loader = createBankLoader({ http: browserHttp, local: platform.local, keys, embedded: embeddedBank, pageUrl });
const draftWriterId = createWriterId(systemClock);
let resumePending = false;
let invalidResumeLink = false;
let historyQuestionId = null;
let reviewFormDirty = false;

const store = createProgressStore({
  storage: platform,
  keys,
  device,
  course: { id: embeddedBank.id, aliases: embeddedBank.preservedProgressSignatures },
  clock: systemClock,
  storedCustomBank: () => loader.storedCustomBank(),
  report: error => reportError(error),
  hooks: {
    bankConfigured: showConfiguredBank,
    staleTab: () => {
      const bank = store.bank();
      elements["bank-status"].textContent =
        `${bank ? bank.bank.title : embeddedBank.title} changed in another tab. Reload this page to continue with the current question bank.`;
    },
    storageSaved: saved => {
      elements["storage-note"].hidden = saved;
    },
    corruptStorage: (key, message) => {
      console.error(`Stored progress at ${key} could not be read (${message}); leaving it untouched.`);
    }
  }
});
const sync = createSyncClient({
  http: browserHttp,
  device,
  store,
  bankRevision: embeddedBank.revision || "",
  pageUrl,
  hooks: { status: renderSyncStatus, progressMerged: () => renderLoop.refreshProgressDisplay() }
});
const slides = createSlideUi(elements);
const cardHost = createStudyCardHost(elements, slides, course);
const controller = createStudyController({
  store,
  sync,
  course,
  clock: systemClock,
  random,
  writerId: draftWriterId,
  hooks: {
    render: focus => renderLoop.render(focus),
    announce: message => {
      elements.announcement.textContent = message;
    },
    closeParked: focusId => closeParkedQuestion(focusId),
    leaveScreen: mode => renderLoop.leave(mode)
  }
});
const screens = {
  practice: createPracticeScreen(elements, cardHost),
  parked: {
    render: (view, focus) => renderParkedScreen(view, focus),
    hide: () => {
      elements["parked-view"].hidden = true;
      elements["parked-actions"].hidden = true;
    },
    update: view => cardHost.updateStats(view)
  },
  history: {
    render: (view, focus) => renderHistoryScreen(view, focus),
    hide: () => {
      elements["history-view"].hidden = true;
      elements["history-actions"].hidden = true;
    },
    leave: () => {
      historyQuestionId = null;
    }
  },
  settings: {
    render: (view, focus) => renderSettingsScreen(view, focus),
    hide: () => {
      elements["settings-view"].hidden = true;
    },
    leave: () => {
      reviewFormDirty = false;
      elements["review-settings-status"].textContent = "";
    }
  }
};
const renderLoop = createRenderLoop({
  store,
  preferences,
  clock: systemClock,
  prepareEnv: () => controller.prepareEnv(),
  screens,
  hooks: {
    isSuspended: () => resumePending,
    previewOverride: () => (tour.open ? { mode: tourSections[tourStep].dataset.tourMode } : null),
    autoSlidePreview: automaticSlidePreviewEnabled,
    renderChrome,
    updateTotals,
    closeParked: () => closeParkedQuestion()
  }
});

function decodeEmbeddedBank(text) {
  const parsed = parseJson(text);
  const bank = parsed.ok ? decodeBank(parsed.value) : parsed;
  if (!bank.ok) throw new Error(`The question bank in index.html is invalid: ${bank.error.message}`);
  return bank.value;
}

function showConfiguredBank(bank, report) {
  historyQuestionId = null;
  reviewFormDirty = false;
  elements["review-settings-status"].textContent = "";
  const lectureOptions = [
    new Option("All lectures", "all"),
    ...bank.lectureValues.map(number => new Option(lectureFilterLabel(bank.bank, course, number), number))
  ];
  elements["lecture-filter"].replaceChildren(...lectureOptions);
  const paperOptions = [
    new Option("All exam papers", "all"),
    ...bank.paperValues.map(paper => new Option(paperFilterLabel(course, paper), paper))
  ];
  elements["paper-filter"].replaceChildren(...paperOptions);
  const notice = report.revisionChanged
    ? ` Bank updated. ${report.preserved} unchanged question records kept. ${report.cleared} records for revised or removed questions cleared.`
    : "";
  elements["bank-title"].textContent = bank.bank.title;
  elements["exam-date-caption"].textContent = examCaption(bank.deadline);
  elements["bank-status"].textContent =
    `${bank.bank.title} · ${bank.questions.length} questions · ${bank.custom ? "imported bank" : "default bank"}.${notice}`;
  elements["restore-bank"].disabled = !bank.custom;
}

const syncStatusText = {
  syncing: "Syncing…",
  synced: "Progress synced.",
  reload: "Saved on this device. Reload to sync with the updated question bank.",
  retry: "Saved on this device. Sync will retry when you return."
};

function renderSyncStatus(status) {
  const text =
    status.kind === "reload-required" && status.request === "PUT"
      ? syncStatusText.reload
      : (syncStatusText[status.kind] ?? syncStatusText.retry);
  elements["sync-status"].textContent = text;
}

function connectProgress() {
  const connection = device.connect(pageUrl());
  if (connection.cleanUrl !== null) {
    window.history.replaceState(null, "", connection.cleanUrl);
    if (connection.link === "invalid") {
      invalidResumeLink = true;
      elements["progress-tools"].open = true;
      elements["progress-status"].textContent = "This resume link is incomplete.";
    }
  }
  elements["online-progress"].hidden = false;
  renderSyncStatus({ kind: "syncing" });
  return connection.link === "valid";
}

async function copyResumeLink(event) {
  if (!device.key()) return;
  const button = event.currentTarget;
  const url = device.resumeUrl(pageUrl());
  try {
    await navigator.clipboard.writeText(url);
    button.textContent = "Resume link copied";
    elements.announcement.textContent = "Resume link copied. Keep it private.";
    setTimeout(() => {
      button.textContent = "Copy resume link";
    }, 2000);
  } catch {
    openDeviceSettings();
    const input = elements["pair-url"];
    input.value = url;
    elements["pair-panel"].hidden = false;
    input.focus();
    input.select();
  }
  sync.queue();
}

function updateTotals(view) {
  const { questions } = view.bank;
  const totals = studyTotals(questions, view.study.records, view.study.day);
  elements["daily-plan"].hidden = view.study.mode !== "practice";
  elements["questions-done"].textContent = `${totals.done}/${questions.length}`;
  elements["daily-due"].textContent = totals.due;
  elements["daily-recalled"].textContent = totals.recalled;
  elements["daily-plan-progress"].max = Math.max(questions.length, 1);
  elements["daily-plan-progress"].value = totals.done;
  elements["daily-plan-detail"].textContent = studyTotalsDetail(totals, questions.length);
  elements["parked-count"].textContent = totals.parked;
  elements["parked-count"].hidden = !totals.parked;
}

function renderChrome(view) {
  const { mode, lecture, origin, paper, questionOrder } = view.study;
  modeButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.mode === mode)));
  elements["lecture-filter"].value = lecture;
  elements["origin-filter"].value = origin;
  elements["paper-filter"].value = paper;
  elements["question-order"].value = questionOrder;
  elements["filter-panel"].hidden = mode === "settings" || mode === "parked";
  elements["daily-plan-details"].hidden = mode === "settings" || mode === "parked";
  const active = [lecture, origin, paper].filter(value => value !== "all").length;
  elements["filter-summary"].textContent = active ? `Filters (${active} active)` : "Filters";
  updateTotals(view);
}

function setQuestionSourcesOpen(open) {
  const toggle = elements["question-meta-toggle"];
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide sources" : "Show sources";
  elements["question-meta"].hidden = !open;
  elements["settings-show-sources"].checked = open;
}

function setSidebarCollapsed(collapsed) {
  const toggle = elements["sidebar-toggle"];
  const active = document.activeElement;
  if (
    collapsed &&
    !narrowScreen.matches &&
    (elements["sidebar-controls"].contains(active) || elements["sidebar-progress"].contains(active))
  ) {
    toggle.focus({ preventScroll: true });
  }
  elements["study-layout"].toggleAttribute("data-sidebar-collapsed", collapsed);
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.title = label;
}

function automaticSlidePreviewEnabled() {
  return preferences.get("slidePreview") ?? desktopSlideScreen.matches;
}

function applySlidePreviewPreference() {
  const saved = preferences.get("slidePreview");
  elements["settings-slide-preview"].value = saved === null ? "auto" : String(saved);
  cardHost.refreshSlidePreview(automaticSlidePreviewEnabled());
}

const tour = elements["quick-tour"];
const allTourSections = [...tour.querySelectorAll("[data-tour-step]")];
let tourSections = allTourSections;
let tourAnswers = [...tour.querySelectorAll("[data-tour-answer]")];
const tourReviewHint = "Missed answers come back later in the session or the next day.";
let tourStep = 0;
let tourSampleQuestion = null;
let tourSampleNumber = 1;
let tourOpener = null;
let tourWasOpened = false;
let tourScrollY = 0;
let tourDevicePanelWasOpen = false;
let tourHighlighted = null;

function renderTourSample() {
  const bank = store.bank();
  if (!bank || !tourSampleQuestion) return;
  const sample = sampleQuestion(tourSampleQuestion, bank.variants, tourSampleNumber);
  const isExam = sample.kind === "original";
  const modified = isExam && tourSampleNumber > 1;
  elements["tour-sample-status"].textContent = `${modified ? "Practice sample" : "Sample"} ${tourSampleNumber}/3`;
  const wording = elements["tour-exam-wording"];
  wording.hidden = !isExam;
  wording.textContent = modified ? "Modified" : "Original wording";
  wording.toggleAttribute("data-modified", modified);
  elements["tour-sample-stem"].textContent = sample.stem;
}

function showTourStep(index) {
  tourStep = index;
  const current = tourSections[index];
  allTourSections.forEach(section => {
    section.hidden = section !== current;
  });
  elements["tour-counter"].textContent = `${index + 1} of ${tourSections.length}`;
  elements["tour-title"].textContent = current.dataset.tourTitle;
  elements["tour-back"].hidden = index === 0;
  elements["tour-next"].textContent = tourSections[index + 1]?.dataset.tourEntry || "Done";
  tourHighlighted?.removeAttribute("data-tour-highlight");
  const target = current.dataset.tourTarget;
  tourHighlighted = elements[target];
  tour.toggleAttribute("data-walkthrough", Boolean(tourHighlighted));
  elements["progress-tools"].open = target === "progress-tools" || tourDevicePanelWasOpen;
  if (!tour.open) return;
  renderLoop.render();
  tourHighlighted?.setAttribute("data-tour-highlight", "");
  elements["tour-title"].focus({ preventScroll: true });
  tour.scrollTop = 0;
  if (tourHighlighted) tourHighlighted.scrollIntoView({ block: "start", behavior: "instant" });
  else window.scrollTo({ top: tourScrollY, behavior: "instant" });
}

function openQuickTour(opener = null) {
  const bank = store.bank();
  if (!store.study() || !bank || tour.open || document.querySelector("dialog[open]")) return;
  const exampleId = bank.variants.has(course.tour.sampleQuestionId)
    ? course.tour.sampleQuestionId
    : bank.variants.keys().next().value;
  tourSampleQuestion = bank.byId.get(exampleId);
  tourSections = allTourSections.filter(
    section => tourSampleQuestion || section.dataset.tourTarget !== "sample-settings"
  );
  tourSampleNumber = 1;
  if (tourSampleQuestion) renderTourSample();
  tourOpener = opener;
  tourScrollY = window.scrollY;
  tourDevicePanelWasOpen = elements["progress-tools"].open;
  const answers = tourAnswers;
  tourAnswers = shuffleOptionOrder(
    answers.map(button => button.textContent),
    random
  ).map(index => answers[index]);
  tourAnswers.forEach((button, index) => {
    button.disabled = false;
    button.classList.remove("choice-correct", "choice-incorrect");
    button.setAttribute("aria-keyshortcuts", String(index + 1));
    button.querySelector(".choice-letter").textContent = String(index + 1);
  });
  elements["tour-peek"].before(...tourAnswers);
  elements["tour-slide"].hidden = true;
  elements["tour-peek"].hidden = false;
  elements["tour-peek-label"].textContent = "Practice with slide";
  elements["tour-score"].hidden = true;
  elements["tour-review-note"].textContent = tourReviewHint;
  elements["tour-devices"].textContent =
    "Copy your private resume link here or at the top of the page and open it on another device. Settings also lets you adjust review timing and back up your progress.";
  tour.showModal();
  tourWasOpened = true;
  preferences.set("tourSeen", true);
  showTourStep(0);
}

function closeQuickTour() {
  if (!tour.open) return;
  tour.close();
  tourHighlighted?.removeAttribute("data-tour-highlight");
  tourHighlighted = null;
  tour.removeAttribute("data-walkthrough");
  elements["progress-tools"].open = tourDevicePanelWasOpen;
  renderLoop.render();
  window.scrollTo({ top: tourScrollY, behavior: "instant" });
  const studyQuestion = !elements["question-view"].hidden && elements["question-title"];
  const progressHeading = !elements["history-view"].hidden && elements["history-title"];
  const parkedHeading = !elements["parked-view"].hidden && elements["parked-title"];
  (tourOpener || studyQuestion || progressHeading || parkedHeading || elements.quiz).focus({ preventScroll: true });
}

function answerTourQuestion(choice) {
  if (tourStep !== 0 || !elements["tour-score"].hidden) return;
  for (const button of tourAnswers) {
    button.disabled = true;
    const answer = Number(button.dataset.tourAnswer);
    button.classList.toggle("choice-correct", answer === 2);
    button.classList.toggle("choice-incorrect", choice === answer && answer !== 2);
  }
  const feedback = elements["tour-score"];
  const assisted = !elements["tour-slide"].hidden;
  feedback.textContent = assisted
    ? "Practiced with slide. Revenue Streams is the answer. In Study, this card comes back for another try."
    : choice === 2
      ? "Correct. Revenue Streams captures how the business gets paid."
      : "The answer is Revenue Streams. The other blocks describe who you serve, how you reach them, or what you need.";
  elements["tour-peek"].hidden = true;
  feedback.hidden = false;
  feedback.focus();
}

const progressStatusLabels = {
  new: "New",
  learning: "Learning",
  due: "Due now",
  recalled: "Recalled",
  parked: "Parked",
  ungraded: "Ungraded"
};
const progressStatusColors = {
  new: "#b5c5df",
  learning: "#7458e6",
  due: "#df764e",
  recalled: "#1d9a83",
  parked: "#586c96",
  ungraded: "#6eb4d2"
};
const reviewedMostRecently = (left, right) => right.reviewedAt - left.reviewedAt;
const historyComparators = {
  recent: reviewedMostRecently,
  "most-attempts": (left, right) => right.attempts - left.attempts,
  "fewest-attempts": (left, right) => left.attempts - right.attempts,
  accuracy: (left, right) => left.accuracy - right.accuracy,
  due: (left, right) => left.nextReview.localeCompare(right.nextReview),
  lecture: (left, right) =>
    compareLectures(left.question, right.question) || lecturePage(left.question) - lecturePage(right.question)
};
const mostRecentlyParked = (left, right) => right.parkedAt - left.parkedAt;
const parkedComparators = {
  recent: mostRecentlyParked,
  oldest: (left, right) => left.parkedAt - right.parkedAt,
  lecture: historyComparators.lecture,
  attempts: historyComparators["most-attempts"]
};
let recallSeries = [];
let selectedRecallDay = "";
let activeChartView = "week";
let activityScale = 4;
let chartTransition;

function drawActivityBars(context, columnWidth, inset, baseline) {
  const barWidth = Math.min(columnWidth * 0.62, 33);
  recallSeries.forEach(([, stats], index) => {
    const x = (index + 0.5) * columnWidth - barWidth / 2;
    let y = baseline;
    for (const [type, { color }] of Object.entries(activityTypes)) {
      const height = (baseline - inset) * (stats[type] / activityScale);
      context.fillStyle = color;
      context.fillRect(x, y - height, barWidth, height);
      y -= height;
    }
  });
}

function drawRecallChart() {
  const canvas = elements["recall-canvas"];
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const density = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const context = canvas.getContext("2d");
  if (!context) return;
  context.scale(density, density);
  const inset = 7;
  const baseline = height - inset;
  const dayWidth = width / Math.max(1, recallSeries.length);
  const selectedIndex = recallSeries.findIndex(([day]) => day === selectedRecallDay);
  if (selectedIndex >= 0) {
    const x = (selectedIndex + 0.5) * dayWidth;
    context.strokeStyle = "#b9d9ff55";
    context.setLineDash([3, 4]);
    context.beginPath();
    context.moveTo(x, inset);
    context.lineTo(x, baseline);
    context.stroke();
    context.setLineDash([]);
  }
  if (activeChartView === "activity") {
    drawActivityBars(context, dayWidth, inset, baseline);
    return;
  }

  const points = recallSeries.map(([day, stats], index) => {
    if (!stats.attempts) return null;
    return { day, x: (index + 0.5) * dayWidth, y: baseline - (baseline - inset) * (stats.correct / stats.attempts) };
  });
  const segments = [];
  let segment = [];
  for (const point of [...points, null]) {
    if (point) segment.push(point);
    else {
      if (segment.length > 1) segments.push(segment);
      segment = [];
    }
  }
  const fill = context.createLinearGradient(0, inset, 0, baseline);
  fill.addColorStop(0, "#7ac7ff54");
  fill.addColorStop(1, "#7ac7ff0c");
  context.strokeStyle = "#a0dfff";
  context.lineWidth = 2.4;
  context.fillStyle = fill;
  for (const segment of segments) {
    context.beginPath();
    context.moveTo(segment[0].x, segment[0].y);
    for (let index = 1; index < segment.length; index += 1) {
      const previous = segment[index - 1];
      const point = segment[index];
      const middle = (previous.x + point.x) / 2;
      context.bezierCurveTo(middle, previous.y, middle, point.y, point.x, point.y);
    }
    context.stroke();
    context.lineTo(segment.at(-1).x, baseline);
    context.lineTo(segment[0].x, baseline);
    context.closePath();
    context.fill();
  }
  for (const point of points.filter(Boolean)) {
    const selected = point.day === selectedRecallDay;
    context.fillStyle = selected ? "#f5fbff" : "#a0dfff";
    context.strokeStyle = "#1c2f50";
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(point.x, point.y, selected ? 5 : 3.8, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
  }
}

function chartPointLabel(stats) {
  const date = shortDayFormatter.format(calendarDate(stats.day));
  if (activeChartView === "activity" && stats.attempts) {
    return `${date} · ${stats.attempts} ${stats.attempts === 1 ? "attempt" : "attempts"} across ${stats.cards} ${stats.cards === 1 ? "card" : "cards"} · ${stats.new} new, ${stats.recall} recall, ${stats.retry} retry`;
  }
  const label = stats.time ? `Attempt ${stats.attempts} at ${timeFormatter.format(stats.time)}` : date;
  return stats.attempts
    ? `${label} · ${recallAccuracy(stats)} · ${stats.correct}/${stats.attempts} correct`
    : `${label} · No recorded attempts`;
}

function selectRecallDay(day) {
  selectedRecallDay = day;
  const stats = recallSeries.find(([date]) => date === day)?.[1];
  const detail = elements["recall-day-detail"];
  detail.textContent = stats
    ? chartPointLabel(stats)
    : activeChartView === "activity"
      ? "Activity starts with attempts recorded after this update."
      : "The timeline starts with your first multiple-choice answer without slides.";
  for (const button of elements["recall-chart"].querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.recallDay === day));
  }
  drawRecallChart();
}

function renderRecallTrend(cards, study = store.study()) {
  const byDay = new Map();
  for (let offset = 1 - recallTrendDays; offset <= 0; offset += 1) {
    const day = dayOf(calendarDate(study.day, offset));
    byDay.set(day, { day, attempts: 0, correct: 0, cards: 0, new: 0, recall: 0, retry: 0 });
  }
  const recent = { attempts: 0, correct: 0 };
  const today = [];
  const activity = preferences.get("chartView") === "activity";
  for (const question of cards) {
    const record = study.records[question.id];
    const stored = activity ? record?.activityByDay : record?.firstRecallByDay;
    for (const [day, value] of Object.entries(stored || {})) {
      const stats = byDay.get(day);
      if (!stats) continue;
      if (activity) {
        const attempts = Object.values(value);
        if (attempts.length) stats.cards += 1;
        stats.attempts += attempts.length;
        recent.attempts += attempts.length;
        for (const type of attempts) stats[type] += 1;
        continue;
      }
      stats.attempts += 1;
      recent.attempts += 1;
      if (value[1]) {
        stats.correct += 1;
        recent.correct += 1;
      }
      if (day === study.day) today.push(value);
    }
  }

  recallSeries = [...byDay];
  const measuredDays = recallSeries.filter(([, stats]) => stats.attempts).length;
  const view = preferences.get("chartView") || (measuredDays === 1 && today.length ? "today" : "week");
  if (view !== activeChartView) selectedRecallDay = "";
  activeChartView = view;
  if (view === "today") {
    const sampleCount = Math.min(today.length, recallTrendDays);
    const sampleIndices = new Set(
      Array.from({ length: sampleCount }, (_, index) =>
        sampleCount === 1 ? 0 : Math.round((index * (today.length - 1)) / (sampleCount - 1))
      )
    );
    today.sort(([left], [right]) => left - right);
    recent.correct = 0;
    recent.attempts = today.length;
    recallSeries = [];
    today.forEach(([time, correct], index) => {
      if (correct) recent.correct += 1;
      if (sampleIndices.has(index)) {
        const attempts = index + 1;
        recallSeries.push([String(attempts), { day: study.day, time, attempts, correct: recent.correct }]);
      }
    });
  }
  activityScale = Math.max(4, Math.ceil(Math.max(...recallSeries.map(([, stats]) => stats.attempts), 0) / 4) * 4);
  elements["recall-scale-top"].textContent = activity ? activityScale : "100%";
  elements["recall-scale-middle"].textContent = activity ? activityScale / 2 : "50%";
  elements["recall-scale-zero"].textContent = activity ? "0" : "0%";
  elements["recall-trend-title"].textContent = chartViewTitles[view];
  for (const button of elements["recall-view-controls"].querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.chartView === view));
  }
  elements["recall-trend"].toggleAttribute("data-empty", !recent.attempts);
  elements["recall-trend-total"].hidden = !recent.attempts;
  elements["recall-trend-note"].hidden = activity;
  elements["recall-trend-note"].textContent =
    view === "today"
      ? "Running accuracy by attempt. First multiple-choice tries without slides."
      : "First multiple-choice try per card each day, without slides.";
  const legend = elements["activity-legend"];
  legend.hidden = !activity;
  if (activity && !legend.children.length) {
    for (const { label, color } of Object.values(activityTypes)) {
      const key = document.createElement("span");
      key.style.setProperty("--activity-color", color);
      key.textContent = label;
      legend.append(key);
    }
  }
  elements["recall-recent-accuracy"].textContent = activity ? recent.attempts : recallAccuracy(recent);
  elements["recall-recent-attempts"].textContent = activity
    ? recent.attempts === 1
      ? "attempt"
      : "attempts"
    : `${recent.correct}/${recent.attempts} correct`;
  const chart = elements["recall-chart"];
  chart.style.setProperty("--chart-points", Math.max(1, recallSeries.length));
  chart.setAttribute("aria-label", activity ? "Daily study activity" : "Recall accuracy");
  chart.replaceChildren(
    ...recallSeries.map(([key, stats]) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "recall-day";
      button.dataset.recallDay = key;
      button.setAttribute("aria-label", chartPointLabel(stats));
      if (view === "today") {
        button.textContent = key;
      } else {
        const date = document.createElement("time");
        date.dateTime = stats.day;
        const label = document.createElement("span");
        label.className = "recall-date";
        label.textContent = shortDayFormatter.format(calendarDate(stats.day));
        const weekday = document.createElement("span");
        weekday.className = "recall-weekday";
        weekday.textContent = weekdayFormatter.format(calendarDate(stats.day));
        date.append(label, weekday);
        button.append(date);
      }
      item.append(button);
      return item;
    })
  );
  const latest = recallSeries.findLast(([, stats]) => stats.attempts);
  const previous = recallSeries.find(([key, stats]) => key === selectedRecallDay && stats.attempts);
  selectRecallDay(previous?.[0] || latest?.[0] || "");
}

function renderStatusChart(counts, selected) {
  const legend = elements["status-legend"];
  if (!legend.children.length) {
    for (const [status, label] of Object.entries(progressStatusLabels)) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.progressStatus = status;
      button.style.setProperty("--status-color", progressStatusColors[status]);
      const title = document.createElement("span");
      title.textContent = label;
      button.append(title, document.createElement("strong"));
      legend.append(button);
    }
  }
  let cumulative = 0;
  const stops = [];
  for (const button of legend.children) {
    const status = button.dataset.progressStatus;
    const count = counts[status] || 0;
    button.lastElementChild.textContent = count;
    button.setAttribute("aria-pressed", String(selected === status));
    if (!count) continue;
    const start = (cumulative / counts.all) * 100;
    cumulative += count;
    const end = (cumulative / counts.all) * 100;
    stops.push(`${progressStatusColors[status]} ${start}% ${end}%`);
  }
  const ring = elements["status-ring"];
  if (stops.length) ring.style.setProperty("--ring-stops", stops.join(", "));
  else ring.style.removeProperty("--ring-stops");
  elements["status-seen-percent"].textContent = counts.all ? `${Math.round((counts.seen / counts.all) * 100)}%` : "—";
}

function renderProgressStats(cards, bank = store.bank(), study = store.study()) {
  const stats = studyTotals(cards, study.records, study.day);
  elements["history-seen"].textContent = `${stats.seen} / ${cards.length}`;
  elements["history-accuracy"].textContent = recallAccuracy(stats);
  elements["history-accuracy"].title = stats.attempts
    ? `${stats.correct} of ${stats.attempts} scored attempts correct`
    : "No scored attempts yet";
  elements["history-repeat"].textContent = stats.repeated;
  elements["history-recalled"].textContent = stats.recalled;
  renderRecallTrend(cards, study);

  const lectures = new Map();
  for (const question of cards) {
    if (!lectures.has(question.lecture)) lectures.set(question.lecture, []);
    lectures.get(question.lecture).push(question);
  }
  elements["history-lectures"].hidden = lectures.size < 2;
  const orderedLectures = [...lectures].sort(([left], [right]) => (left || Infinity) - (right || Infinity));
  elements["history-lecture-rows"].replaceChildren(
    ...orderedLectures.map(([lecture, group]) => {
      const groupStats = studyTotals(group, study.records, study.day);
      const row = document.createElement("tr");
      const title = document.createElement("th");
      title.scope = "row";
      title.textContent = lectureDisplayName(bank.bank, course, lecture);
      row.append(title);
      for (const value of [`${groupStats.seen}/${group.length}`, groupStats.due, recallAccuracy(groupStats)]) {
        row.insertCell().textContent = value;
      }
      return row;
    })
  );
}

function renderHistoryList(bank = store.bank(), study = store.study()) {
  if (!bank || !study) return;
  const cards = scopedQuestions(bank.questions, study);
  const select = elements["history-status"];
  const selected = select.value;
  elements["history-sort"].value = study.historySort;
  const query = elements["history-search"].value.trim().toLowerCase();
  const wrongOnly = elements["history-wrong"].checked;
  const counts = { seen: 0, all: cards.length };
  const matching = [];
  for (const question of cards) {
    const record = study.records[question.id];
    const seen = Boolean(record?.firstSeen);
    const status = progressStatus(question, record, study.day);
    counts[status] = (counts[status] || 0) + 1;
    if (seen) counts.seen += 1;
    if (selected === "seen" ? !seen : selected !== "all" && selected !== status) continue;
    if (wrongOnly && !hadIncorrectAnswer(record)) continue;
    if (
      query &&
      !`${question.stem} ${question.concept || ""} ${originText(question, course)}`.toLowerCase().includes(query)
    )
      continue;
    const reviewedAt = record?.syncReviewedAt || Date.parse(record?.lastReviewed || record?.firstSeen) || 0;
    const attempts = Number(record?.recallAttempts) || 0;
    const accuracy = attempts ? Number(record.recallCorrect || 0) / attempts : Infinity;
    const nextReview = status === "due" ? study.day : record?.parked ? "" : record?.due;
    matching.push({
      question,
      record,
      seen,
      status,
      reviewedAt,
      attempts,
      accuracy,
      nextReview: nextReview || "9999-12-31"
    });
  }
  select.replaceChildren(
    ...Object.entries({ seen: "Seen", all: "All cards", ...progressStatusLabels }).map(
      ([value, name]) => new Option(`${name} (${counts[value] || 0})`, value, false, value === selected)
    )
  );
  elements["history-wrong-note"].hidden = !wrongOnly;
  renderStatusChart(counts, selected);
  const comparator = historyComparators[study.historySort];
  matching.sort((left, right) => comparator(left, right) || reviewedMostRecently(left, right));
  const rows = matching.map(({ question, record, seen, status, attempts: count, nextReview }) => {
    const item = document.createElement("li");
    const row = document.createElement(seen ? "button" : "div");
    row.className = "history-row";
    if (seen) {
      row.type = "button";
      row.dataset.historyQuestion = question.id;
    }
    const stem = document.createElement("span");
    stem.className = "history-stem";
    stem.textContent = question.stem;
    const badge = document.createElement("span");
    badge.className = "history-status";
    badge.dataset.status = status;
    badge.textContent = progressStatusLabels[status];
    const origin = document.createElement("span");
    origin.className = "history-meta";
    origin.textContent = record?.lastResult
      ? `${originText(question, course)} · ${historyResultLabel(record)}`
      : originText(question, course);
    const attempts = document.createElement("span");
    attempts.className = "history-meta history-attempts";
    attempts.textContent = `${count} ${count === 1 ? "attempt" : "attempts"}`;
    if (study.historySort === "accuracy" && count) {
      attempts.textContent = `${record.recallCorrect || 0}/${count} correct`;
    } else if (study.historySort === "due" && nextReview !== "9999-12-31") {
      attempts.textContent = shortDayFormatter.format(calendarDate(nextReview));
      attempts.title = "Next review";
    } else if (study.historySort === "lecture" && question.lecture > 0) {
      attempts.textContent = `Lecture ${question.lecture}`;
    }
    row.append(stem, badge, origin, attempts);
    item.append(row);
    return item;
  });
  elements["history-list"].replaceChildren(...rows);
  elements["history-count"].textContent = rows.length
    ? `${rows.length} ${rows.length === 1 ? "question" : "questions"}`
    : selected === "seen" && !query && !wrongOnly && !counts.seen
      ? "Questions you work through will appear here."
      : "No questions match these filters.";
}

function renderHistoryScreen(view, focus) {
  const openId = view.preview ? null : historyQuestionId;
  const scoped = scopedQuestions(view.bank.questions, view.study);
  const question = openId && scoped.find(item => item.id === openId && !isUnseen(view.study.records[item.id]));
  elements["history-actions"].hidden = !question;
  elements["history-view"].hidden = Boolean(question);
  if (question) {
    const record = view.study.records[question.id];
    const queued = reviewRequested(record) && !record.parked;
    const button = elements["queue-history-question"];
    button.disabled = queued;
    button.textContent = queued ? "Queued for review" : "Queue for review";
    cardHost.showCard(createHistoryCard(question, record, view.study.day), view);
  } else {
    if (!view.preview) historyQuestionId = null;
    cardHost.hideCard();
    renderProgressStats(scoped, view.bank, view.study);
    renderHistoryList(view.bank, view.study);
  }
  if (focus) elements[question ? "question-title" : "history-title"].focus();
}

function parkedSelection(bank = store.bank(), study = store.study()) {
  const terms = elements["parked-search"].value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const origin = elements["parked-origin"].value;
  const rows = [];
  let total = 0;
  for (const question of bank.questions) {
    const record = study.records[question.id];
    if (!record?.parked) continue;
    total += 1;
    if (origin !== "all" && origin !== question.kind) continue;
    const lecture = question.lecture > 0 ? `Lecture ${question.lecture}` : "Historical material";
    const format = questionFormat(question).kind === "free-response" ? "Written response" : "Multiple choice";
    const source = originText(question, course);
    const text =
      `${question.stem} ${question.concept || ""} ${source} ${lecture} ${lectureDisplayName(bank.bank, course, question.lecture)} ${format}`.toLowerCase();
    if (!terms.every(term => text.includes(term))) continue;
    const parkedAt = record.syncParkedAt || record.syncReviewedAt || Date.parse(record.firstSeen) || 0;
    rows.push({ question, source, lecture, format, parkedAt, attempts: Number(record.recallAttempts) || 0 });
  }
  const compare = parkedComparators[study.parkedSort];
  rows.sort((left, right) => compare(left, right) || mostRecentlyParked(left, right));
  return { rows, total };
}

function parkedRowFor(id) {
  return id && elements["parked-list"].querySelector(`[data-parked-question="${CSS.escape(id)}"]`);
}

function renderParkedList(bank = store.bank(), study = store.study()) {
  if (!bank || !study) return;
  const { rows, total } = parkedSelection(bank, study);
  const focusedQuestion = document.activeElement?.dataset.parkedQuestion;
  elements["parked-sort"].value = study.parkedSort;
  elements["parked-filters"].hidden = !total;
  elements["parked-list"].replaceChildren(
    ...rows.map(({ question, source, lecture, format }) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "history-row parked-row";
      button.dataset.parkedQuestion = question.id;
      const stem = document.createElement("span");
      stem.className = "history-stem";
      stem.textContent = question.stem;
      const meta = document.createElement("span");
      meta.className = "history-meta";
      meta.textContent = `${source} · ${lecture} · ${format}`;
      button.append(stem, meta);
      item.append(button);
      return item;
    })
  );
  elements["parked-summary"].textContent = !total
    ? "Park a question in Study to find it here."
    : !rows.length
      ? `No matches among ${total} parked ${total === 1 ? "question" : "questions"}.`
      : `${rows.length < total ? `${rows.length} of ` : ""}${total} parked ${total === 1 ? "question" : "questions"}`;
  if (focusedQuestion)
    (parkedRowFor(focusedQuestion) || (total ? elements["parked-search"] : elements["parked-title"])).focus({
      preventScroll: true
    });
}

function renderParkedScreen(view, focus) {
  if (view.card) {
    elements["parked-view"].hidden = true;
    elements["parked-actions"].hidden = false;
    cardHost.showCard(view.card, view);
    if (focus) elements[focus].focus();
    return;
  }
  cardHost.hideCard();
  elements["parked-actions"].hidden = true;
  elements["parked-view"].hidden = false;
  renderParkedList(view.bank, view.study);
  if (focus) elements["parked-title"].focus();
}

function closeParkedQuestion(focusId) {
  const study = store.study();
  if (study) delete study.sessions.parked;
  renderLoop.render(focusId ? undefined : "parked-title");
  if (focusId) (parkedRowFor(focusId) || elements["parked-title"]).focus();
}

function renderSettingsScreen(view, focus) {
  cardHost.hideCard();
  elements["settings-view"].hidden = false;
  elements["sample-settings"].hidden = !view.bank.variants.size;
  const { sampling, examSamples } = view.sampling;
  elements["sample-exam-questions"].disabled = !sampling.enabled;
  elements["sample-questions"].checked = sampling.enabled;
  elements["sample-exam-questions"].checked = examSamples.enabled;
  if (!reviewFormDirty) {
    const { mode, days, retry } = view.study.reviewSettings;
    elements["review-mode"].value = mode;
    elements["review-days"].value = days;
    elements["same-session-retries"].checked = retry;
    updateReviewIntervalPreview();
  }
  if (focus) elements["settings-title"].focus();
}

function updateReviewIntervalPreview() {
  const fixed = elements["review-mode"].value === "fixed";
  const input = elements["review-days"];
  input.max = reviewDaysLimit(elements["review-mode"].value);
  elements["review-days-label"].textContent = fixed ? "Repeat every (days)" : "Maximum interval (days)";
  const days = input.valueAsNumber;
  const range = [...new Set(intervals.map(interval => Math.min(interval, days)))].join(" → ");
  elements["review-intervals"].textContent = !input.validity.valid
    ? "Enter a whole number within the allowed range."
    : fixed
      ? `Repeat every ${days} ${days === 1 ? "day" : "days"} after a successful review.`
      : `${range} ${days === 1 ? "day" : "days"}`;
}

function openDeviceSettings() {
  const study = store.study();
  if (!study) return;
  store.reconcile();
  study.mode = "settings";
  renderLoop.render();
  const panel = elements["progress-tools"];
  panel.open = true;
  panel.querySelector("summary").focus();
}

function applyStudyShortcuts() {
  cardHost.refreshShortcuts(preferences.get("shortcuts"));
}

function downloadJSON(name, payload) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2) + "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function saveSourcesPreference(open) {
  preferences.set("sourcesOpen", open);
  setQuestionSourcesOpen(open);
}

elements["question-meta-toggle"].addEventListener("click", () =>
  saveSourcesPreference(elements["question-meta"].hidden)
);
elements["settings-show-sources"].addEventListener("change", event => saveSourcesPreference(event.target.checked));
elements["sidebar-toggle"].addEventListener("click", event => {
  const collapsed = event.currentTarget.getAttribute("aria-expanded") === "true";
  preferences.set("sidebarCollapsed", collapsed);
  setSidebarCollapsed(collapsed);
});
elements["settings-slide-preview"].addEventListener("change", event => {
  const { value } = event.target;
  preferences.set("slidePreview", value === "auto" ? null : value === "true");
  applySlidePreviewPreference();
});
elements["settings-shortcuts"].addEventListener("change", event => {
  preferences.set("shortcuts", event.target.checked);
  applyStudyShortcuts();
});
slides.bindEvents();
mountStudyEvents({
  dom: elements,
  slides,
  shortcutsEnabled: () => preferences.get("shortcuts"),
  currentCard: () => cardHost.currentCard(),
  dispatch: action => controller.dispatch(action)
});
elements["parked-search"].addEventListener("input", () => renderParkedList());
elements["parked-origin"].addEventListener("change", () => renderParkedList());
elements["parked-sort"].addEventListener("change", event => {
  const study = store.study();
  if (!study) return;
  study.parkedSort = event.currentTarget.value;
  renderParkedList();
  store.save();
});
elements["parked-list"].addEventListener("click", event => {
  const button = event.target.closest("button[data-parked-question]");
  if (!button || controller.refreshBeforeAction()) return;
  const study = store.study();
  if (!study || study.mode !== "parked") return;
  const { rows } = parkedSelection();
  const index = rows.findIndex(({ question }) => question.id === button.dataset.parkedQuestion);
  if (index < 0) {
    renderParkedList();
    return;
  }
  const items = rows.slice(index).map(({ question }) => ({ id: question.id, retry: false }));
  study.sessions.parked = { items, index: 0, selected: null, feedback: null };
  renderLoop.render("question-title");
});
elements["parked-back"].addEventListener("click", () => {
  const session = store.study()?.sessions.parked;
  closeParkedQuestion(session?.items[session.index]?.id);
});
elements["history-search"].addEventListener("input", () => renderHistoryList());
elements["history-status"].addEventListener("change", () => renderHistoryList());
elements["history-wrong"].addEventListener("change", () => renderHistoryList());
elements["history-sort"].addEventListener("change", event => {
  const study = store.study();
  if (!study) return;
  study.historySort = event.currentTarget.value;
  renderHistoryList();
  store.save();
});
elements["status-legend"].addEventListener("click", event => {
  const button = event.target.closest("button[data-progress-status]");
  if (!button) return;
  const select = elements["history-status"];
  const status = button.dataset.progressStatus;
  select.value = select.value === status ? "seen" : status;
  renderHistoryList();
});
elements["recall-view-controls"].addEventListener("click", event => {
  const button = event.target.closest("button[data-chart-view]");
  if (!button || preferences.get("chartView") === button.dataset.chartView) return;
  const bank = store.bank();
  const study = store.study();
  if (!bank || !study) return;
  preferences.set("chartView", button.dataset.chartView);
  renderRecallTrend(scopedQuestions(bank.questions, study), study);
  const canvas = elements["recall-canvas"];
  if (typeof canvas.animate === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    chartTransition?.cancel();
    chartTransition = canvas.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0)" }], {
      duration: 540,
      easing: "cubic-bezier(0.25, 0.6, 0.3, 1)"
    });
  }
});
for (const type of ["click", "focusin", "pointerover"]) {
  elements["recall-chart"].addEventListener(type, event => {
    if (type === "pointerover" && event.pointerType !== "mouse") return;
    const button = event.target.closest("button[data-recall-day]");
    if (button && selectedRecallDay !== button.dataset.recallDay) selectRecallDay(button.dataset.recallDay);
  });
}
new ResizeObserver(drawRecallChart).observe(elements["recall-canvas"]);
elements["history-list"].addEventListener("click", event => {
  const question = event.target.closest("button[data-history-question]");
  if (!question) return;
  historyQuestionId = question.dataset.historyQuestion;
  renderLoop.render("question-title");
});
elements["history-back"].addEventListener("click", () => {
  historyQuestionId = null;
  renderLoop.render("history-title");
});
elements["queue-history-question"].addEventListener("click", () => {
  if (controller.refreshBeforeAction()) return;
  const study = store.study();
  if (!study || study.mode !== "history") return;
  const record = study.records[historyQuestionId];
  if (!record?.firstSeen || (reviewRequested(record) && !record.parked)) return;
  record.reviewRequestedAt = nextStamp(systemClock.now(), record.syncReviewedAt || 0);
  if (record.parked) {
    record.parked = false;
    record.syncParkedAt = nextStamp(systemClock.now(), record.syncParkedAt || 0);
  }
  elements.announcement.textContent = "Question added to Study.";
  renderLoop.render();
  sync.queue();
});
modeButtons.forEach(button =>
  button.addEventListener("click", () => {
    controller.dispatchView({ type: "set-mode", mode: button.dataset.mode });
  })
);
elements["lecture-filter"].addEventListener("change", event => {
  controller.dispatchView({ type: "set-lecture", lecture: event.target.value });
});
elements["origin-filter"].addEventListener("change", event => {
  controller.dispatchView({ type: "set-origin", origin: event.target.value });
});
elements["paper-filter"].addEventListener("change", event => {
  controller.dispatchView({ type: "set-paper", paper: event.target.value });
});
elements["question-order"].addEventListener("change", event => {
  controller.dispatchView({ type: "set-question-order", order: event.target.value });
});
elements["review-mode"].addEventListener("change", event => {
  const study = store.study();
  if (!study) return;
  const mode = event.target.value;
  elements["review-days"].value =
    study.reviewSettings.mode === mode
      ? study.reviewSettings.days
      : mode === "fixed"
        ? intervals[0]
        : defaultReviewSettings.days;
  updateReviewIntervalPreview();
});
elements["review-settings"].addEventListener("input", () => {
  reviewFormDirty = true;
  elements["review-settings-status"].textContent = "";
  updateReviewIntervalPreview();
});
elements["review-settings"].addEventListener("submit", event => {
  event.preventDefault();
  if (!store.study() || !event.currentTarget.reportValidity()) return;
  const mode = elements["review-mode"].value;
  const days = elements["review-days"].valueAsNumber;
  const retry = elements["same-session-retries"].checked;
  const result = store.saveReviewSettings({ mode, days, retry });
  const status = elements["review-settings-status"];
  if (result === "stale") {
    status.textContent = "Reload to use the current question bank before saving.";
    return;
  }
  if (result !== "saved") return;
  reviewFormDirty = false;
  status.textContent = "Review schedule saved.";
  renderLoop.render();
  sync.queue();
});
for (const [id, key] of [
  ["sample-questions", "sampling"],
  ["sample-exam-questions", "examSamples"]
]) {
  elements[id].addEventListener("change", event => {
    if (store.setSampling(key, event.target.checked) !== "saved") return;
    renderLoop.render();
    sync.queue();
  });
}
elements["download-bank"].addEventListener("click", () => {
  const bank = store.bank();
  if (!store.study() || !bank) return;
  store.reconcile();
  downloadJSON("questions.json", bank.bank);
});
elements["import-bank"].addEventListener("click", () => elements["bank-file"].click());
elements["bank-file"].addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const candidate = loader.decodeCustomBank(await file.text());
    if (!candidate.ok) {
      elements["bank-status"].textContent = `Bank not loaded: ${candidate.error.message || "invalid JSON"}`;
      return;
    }
    store.configure({ bank: candidate.value, custom: true, variants: noVariants });
    const study = store.study();
    if (study) study.mode = "settings";
    if (!loader.saveCustomBank(candidate.value))
      elements["bank-status"].textContent +=
        " This browser could not persist the imported bank; it remains available in this tab.";
    renderLoop.render();
    sync.queue();
  } catch (error) {
    elements["bank-status"].textContent = `Bank not loaded: ${error.message || "invalid JSON"}`;
  } finally {
    event.target.value = "";
  }
});
elements["restore-bank"].addEventListener("click", () => {
  loader.removeCustomBank();
  window.location.reload();
});
elements["progress-link"].addEventListener("click", openDeviceSettings);
elements["copy-resume"].addEventListener("click", copyResumeLink);
elements["settings-copy-resume"].addEventListener("click", copyResumeLink);
elements["open-tour"].addEventListener("click", event => openQuickTour(event.currentTarget));
elements["tour-skip"].addEventListener("click", closeQuickTour);
elements["tour-back"].addEventListener("click", () => showTourStep(tourStep - 1));
elements["tour-next-sample"].addEventListener("click", () => {
  tourSampleNumber = (tourSampleNumber % 3) + 1;
  renderTourSample();
});
elements["tour-next"].addEventListener("click", () => {
  if (tourStep < tourSections.length - 1) showTourStep(tourStep + 1);
  else closeQuickTour();
});
tour.addEventListener("cancel", event => {
  event.preventDefault();
  closeQuickTour();
});
tourAnswers.forEach(button =>
  button.addEventListener("click", () => answerTourQuestion(Number(button.dataset.tourAnswer)))
);
elements["tour-peek"].addEventListener("click", () => {
  const slide = elements["tour-slide"];
  if (!slide.hidden) {
    answerTourQuestion(null);
    return;
  }
  slide.hidden = false;
  elements["tour-peek-label"].textContent = "Reveal answer";
  slide.focus();
});
elements["tour-review"].addEventListener("click", () => {
  elements["tour-review-note"].textContent =
    "Sample queued. In Study, this returns after 10–15 other questions when the queue allows.";
});
elements["tour-expand-slide"].addEventListener("click", () => {
  const { href, title } = course.tour.slide;
  slides.openViewer({ href, title, asset: slidePreviewAsset(href) });
});
elements["tour-park"].addEventListener("click", () => {
  elements["tour-review-note"].textContent = "Sample parked. In Study, you can bring it back from the Parked tab.";
});
tour.addEventListener("keydown", event => {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  let action;
  if (tourStep === 0 && elements["tour-score"].hidden) {
    if (/^[1-4]$/.test(event.key)) action = tourAnswers[Number(event.key) - 1];
    if (event.key === "5") action = elements["tour-peek"];
  } else if (tourStep === 1 && event.key.toLowerCase() === "r") {
    action = elements["tour-review"];
  } else if (tourStep === 1 && preferences.get("shortcuts") && event.key.toLowerCase() === "f") {
    action = elements["tour-expand-slide"];
  }
  if (!action && (event.key === "Enter" || event.key === " ") && !event.target.closest("button")) {
    action = elements["tour-next"];
  }
  if (!action) return;
  event.preventDefault();
  action.click();
});
elements["open-reset"].addEventListener("click", () => {
  if (!device.key() || !store.study()) return;
  elements["old-resume-link"].value = device.resumeUrl(pageUrl());
  elements["copy-old-resume"].textContent = "Copy current link";
  elements["reset-status"].hidden = true;
  elements["reset-dialog"].showModal();
});
elements["copy-old-resume"].addEventListener("click", async () => {
  const link = elements["old-resume-link"];
  try {
    await navigator.clipboard.writeText(link.value);
    elements["copy-old-resume"].textContent = "Current link copied";
  } catch {
    link.focus();
    link.select();
  }
});
elements["confirm-reset"].addEventListener("click", () => {
  if (!device.key() || !store.study()) return;
  if (!device.replace()) {
    elements["reset-status"].textContent = "Your browser is blocking storage. Allow site storage and try again.";
    elements["reset-status"].hidden = false;
    return;
  }
  window.location.reload();
});
elements["export-progress"].addEventListener("click", () => {
  if (!store.study()) return;
  downloadJSON("study-progress.json", store.exportProgress());
  elements["progress-status"].textContent = "Progress file downloaded.";
});
elements["import-progress"].addEventListener("click", () => elements["progress-file"].click());
elements["progress-file"].addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file || !store.study()) return;
  try {
    const parsed = parseJson(await file.text());
    const result = parsed.ok ? store.importProgress(parsed.value) : { kind: "invalid-json" };
    if (result.kind !== "merged") {
      elements["progress-status"].textContent = {
        "invalid-json": "Choose a valid progress JSON file.",
        "wrong-file": "Choose a progress file for the current question bank.",
        stale: "Reload this question bank and try again."
      }[result.kind];
      return;
    }
    if (result.changed) renderLoop.render();
    elements["progress-status"].textContent = result.matched
      ? `Merged progress for ${result.matched} question${result.matched === 1 ? "" : "s"}.`
      : result.settingsChanged
        ? "Review schedule imported."
        : "No question records in this file match the current bank.";
    sync.queue();
  } catch (error) {
    elements["progress-status"].textContent = error.message;
  } finally {
    event.target.value = "";
  }
});

function refreshStudyView() {
  const outcome = store.reconcile();
  const study = store.study();
  if (outcome === "reconfigured") renderLoop.render();
  else if (outcome !== "same" || (study && study.day !== dayOf(systemClock.date()))) {
    renderLoop.refreshProgressDisplay();
  }
  sync.queue();
}
window.addEventListener("online", () => sync.queue());
window.addEventListener("hashchange", () => {
  if (new URLSearchParams(window.location.hash.slice(1)).has("pair")) window.location.reload();
});
window.addEventListener("focus", () => refreshStudyView());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshStudyView();
});
const applyPreference = {
  sidebarCollapsed: () => setSidebarCollapsed(preferences.get("sidebarCollapsed")),
  slidePreview: applySlidePreviewPreference,
  sourcesOpen: () => setQuestionSourcesOpen(preferences.get("sourcesOpen")),
  shortcuts: applyStudyShortcuts
};
window.addEventListener("storage", event => {
  const bank = store.bank();
  const profile = bank && keys.profile(device.key(), bank.bank.id);
  const change = classifyStorageChange(keys, event.key, profile);
  if (change.kind === "preference") {
    preferences.receive(change.name, event.newValue);
    applyPreference[change.name]();
  } else if (change.kind === "device") {
    if (device.isOtherKey(event.newValue)) window.location.reload();
  } else if (change.kind === "custom-bank") {
    switchBankFromOtherTab(event.newValue);
  } else if (change.kind === "progress") {
    const outcome = store.reconcile();
    if (outcome === "reconfigured") renderLoop.render();
    else if (outcome !== "same") renderLoop.refreshProgressDisplay();
  }
});

function switchBankFromOtherTab(text) {
  if (!text && !loader.servedDefault()) {
    initializeBank();
    return;
  }
  const imported = text ? loader.decodeCustomBank(text) : null;
  if (imported && !imported.ok) {
    store.markStale();
    elements["bank-status"].textContent =
      `Question bank changed in another tab and could not be loaded (${imported.error.message || "invalid JSON"}). Reload this page to continue.`;
    return;
  }
  store.configure(imported ? { bank: imported.value, custom: true, variants: noVariants } : loader.defaults());
  renderLoop.render();
  sync.queue();
}
function adaptFilters() {
  elements["filter-panel"].open = !narrowScreen.matches;
}
narrowScreen.addEventListener("change", adaptFilters);
adaptFilters();
desktopSlideScreen.addEventListener("change", () => {
  if (preferences.get("slidePreview") === null) applySlidePreviewPreference();
});

function bankProblemText(problem) {
  if (!problem) return "";
  if (problem.kind === "saved-bank-invalid")
    return `Saved bank could not be loaded (${problem.message || "invalid JSON"}); using the default bank.`;
  if (problem.kind === "served-bank-unavailable")
    return "Adjacent questions.json was unavailable; using the embedded default bank.";
  return `Adjacent questions.json could not be loaded (${problem.message || "network error"}); using the embedded default bank.`;
}

async function initializeBank() {
  const initial = await loader.loadInitial();
  if (initial.variantsProblem) console.warn(`Scenario samples are off: ${initial.variantsProblem}`);
  const status = bankProblemText(initial.problem);
  if (status && !initial.bank.questions.length) {
    elements["empty-view"].hidden = false;
    elements["empty-title"].textContent = "Question bank could not load";
    elements["empty-message"].textContent = "Check your connection and reload to continue studying.";
    return;
  }
  store.configure(initial);
  const study = store.study();
  if (invalidResumeLink && study) study.mode = "settings";
  if (status) elements["bank-status"].textContent += ` ${status}`;
  if (resumePending) {
    elements["empty-view"].hidden = false;
    elements["empty-title"].textContent = "Opening your study progress";
    elements["empty-message"].textContent = "";
    await sync.run();
    resumePending = false;
  } else {
    sync.queue();
  }
  renderLoop.render();
  elements["copy-resume"].hidden = !device.key();
  if (initial.bank.questions.length && !tourWasOpened && !preferences.get("tourSeen")) openQuickTour();
}
setSidebarCollapsed(preferences.get("sidebarCollapsed"));
setQuestionSourcesOpen(preferences.get("sourcesOpen"));
applySlidePreviewPreference();
applyStudyShortcuts();
resumePending = connectProgress();
initializeBank();
