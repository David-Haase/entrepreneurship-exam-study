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
import { decodeBank, safeRelativePath } from "./core/bank-schema.ts";
import { noVariants } from "./core/bank.ts";
import {
  calendarDate,
  dayFormatter,
  localDay as dayOf,
  shortDayFormatter,
  timeFormatter,
  weekdayFormatter
} from "./core/dates.ts";
import { bankIdentity } from "./core/fingerprint.ts";
import {
  defaultReviewSettings,
  hadIncorrectAnswer,
  intervals,
  mergeFirstRecalls,
  mergeStudyActivity,
  nextStamp,
  recallTrendDays,
  reviewDaysLimit
} from "./core/records.ts";
import { createBankLoader } from "./state/bank-loader.ts";
import { systemClock } from "./state/clock.ts";
import { createDeviceKey } from "./state/device-key.ts";
import { browserHttp } from "./state/http.ts";
import { createPreferences } from "./state/preferences.ts";
import { createProgressStore } from "./state/progress-store.ts";
import { createWriterId, cryptoRandom, random } from "./state/random.ts";
import { browserStorage } from "./state/storage.ts";
import { classifyStorageChange, storageKeys } from "./state/storage-keys.ts";
import { createSyncClient } from "./state/sync.ts";
import course from "virtual:course";

const elements = {};
for (const element of document.querySelectorAll("[id]")) elements[element.id] = element;
const slideViewer = elements["slide-viewer"];
const modeButtons = [...document.querySelectorAll("[data-mode]")];
const selfRatingButtons = [...document.querySelectorAll("[data-self-rating]")];
const establishedRecallDays = 2;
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
const retryDelay = 15;
const minimumRetryDelay = 10;
const narrowScreen = window.matchMedia("(max-width: 47rem)");
const desktopSlideScreen = window.matchMedia("(min-width: 64rem)");
const embeddedBank = decodeEmbeddedBank(elements.questions.textContent);
const pageUrl = () => window.location.href;
const platform = browserStorage();
const keys = storageKeys("tum-entrepreneurship", embeddedBank.id);
const preferences = createPreferences(platform.local, keys);
const device = createDeviceKey(platform.local, keys, cryptoRandom);
const loader = createBankLoader({ http: browserHttp, local: platform.local, keys, embedded: embeddedBank, pageUrl });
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
      elements["bank-status"].textContent =
        `${activeBank.title} changed in another tab. Reload this page to continue with the current question bank.`;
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
  hooks: { status: renderSyncStatus, progressMerged: () => refreshProgressDisplay() }
});
// Read-only mirrors of the store's bank and study state for the study and screen code below; showConfiguredBank
// refreshes them whenever the store configures a bank.
let activeBank = embeddedBank;
let scenarioVariants = noVariants;
let consolidationDay = null;
let questions = [];
let questionById = new Map();
let state = null;
let resumePending = false;
let invalidResumeLink = false;
let historyQuestionId = null;
let reviewFormDirty = false;
const draftWriterId = createWriterId(systemClock);
let studyAttemptSequence = 0;

function decodeEmbeddedBank(text) {
  const parsed = parseJson(text);
  const bank = parsed.ok ? decodeBank(parsed.value) : parsed;
  if (!bank.ok) throw new Error(`The question bank in index.html is invalid: ${bank.error.message}`);
  return bank.value;
}

function lectureDisplayName(number) {
  return activeBank.lectureNames?.[String(number)] || course.lectureNames[String(number)] || `Lecture ${number}`;
}

function sourcePath(group, id, fallback) {
  const candidate = activeBank.sourceFiles?.[group]?.[String(id)] || fallback;
  if (!safeRelativePath(candidate)) throw new Error(`Unsafe ${group} source path for ${id}.`);
  return candidate;
}

function figureSource(question) {
  const fallback = activeBank.figureFallbacks?.[question.id];
  return fallback?.path === question.figure && fallback.figureRevision === question.figureRevision
    ? fallback.data
    : question.figure;
}

function lectureFilterLabel(number) {
  const name = lectureDisplayName(number);
  if (course.nameOnlyLectures.some(lecture => String(lecture) === String(number))) return name;
  return `Lecture ${number}: ${name}`;
}

function showConfiguredBank(bank, report) {
  activeBank = bank.bank;
  scenarioVariants = bank.variants;
  consolidationDay = bank.consolidationDay;
  questions = bank.questions;
  questionById = bank.byId;
  state = store.study();
  historyQuestionId = null;
  reviewFormDirty = false;
  elements["review-settings-status"].textContent = "";
  const lectureOptions = [
    new Option("All lectures", "all"),
    ...bank.lectureValues.map(number => new Option(lectureFilterLabel(number), number))
  ];
  elements["lecture-filter"].replaceChildren(...lectureOptions);
  const paperOptions = [
    new Option("All exam papers", "all"),
    ...bank.paperValues.map(
      paper => new Option(course.paperNames[paper] ? `${course.paperNames[paper]} (${paper})` : paper, paper)
    )
  ];
  elements["paper-filter"].replaceChildren(...paperOptions);
  const notice = report.revisionChanged
    ? ` Bank updated. ${report.preserved} unchanged question records kept. ${report.cleared} records for revised or removed questions cleared.`
    : "";
  elements["bank-title"].textContent = activeBank.title;
  elements["exam-date-caption"].textContent = bank.deadline
    ? `Exam ${dayFormatter.format(calendarDate(bank.deadline))}`
    : "Lecture and exam practice";
  elements["bank-status"].textContent =
    `${activeBank.title} · ${questions.length} questions · ${bank.custom ? "imported bank" : "default bank"}.${notice}`;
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

function localDay(date = systemClock.date()) {
  return dayOf(date);
}

function changeDay() {
  const today = localDay();
  if (state.day !== today) {
    const current = state.sessions[currentKey()];
    state.day = today;
    state.sessions = Object.fromEntries(
      Object.entries(state.sessions).filter(
        ([, session]) => session.feedback || (session === current && session.items[session.index])
      )
    );
  }
}

function isFreeResponse(question) {
  return question.options.length === 0;
}

function isUnscored(question) {
  return Boolean(question.ungraded || question.disputed);
}

function isProgressQuestion(question) {
  return !isUnscored(question);
}

function reviewRequested(record) {
  return (record?.reviewRequestedAt || 0) > (record?.syncReviewedAt || 0);
}

function tomorrowReviews() {
  const tomorrow = localDay(calendarDate(state.day, 1));
  const todayStartedAt = calendarDate(state.day).getTime();
  return scopedQuestions().filter(question => {
    const record = state.records[question.id];
    return (
      record?.due === tomorrow &&
      eligible(question, "practice") &&
      !reviewRequested(record) &&
      (record.reviewRequestedAt || 0) < todayStartedAt
    );
  });
}

function isDue(question) {
  const record = state.records[question.id] || {};
  return reviewRequested(record) || Boolean(record.due && record.due <= state.day && record.lastReviewed !== state.day);
}

function isUnseen(question) {
  return !state.records[question.id]?.firstSeen;
}

function scopedQuestions() {
  return questions.filter(question => {
    if (state.lecture !== "all" && state.lecture !== String(question.lecture)) return false;
    if (state.origin !== "all" && state.origin !== question.kind) return false;
    if (state.paper !== "all" && question.paper !== state.paper) return false;
    return true;
  });
}

function originText(question) {
  if (question.kind === "original") {
    const paper = course.paperNames[question.paper] || question.paper;
    return `Original exam question · ${paper}${question.number !== undefined ? ` · Q${question.number}` : ""}`;
  }
  if (question.kind === "lecture") return "Lecture question";
  return "Generated practice question";
}

function currentKey() {
  return state.mode === "parked" ? "parked" : `${state.mode}/${state.lecture}/${state.origin}/${state.paper}`;
}

function diversify(items) {
  const buckets = new Map();
  for (const item of items) {
    const key = `${item.lecture}/${item.kind}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  const ordered = [];
  while (buckets.size) {
    for (const [key, bucket] of buckets) {
      if (bucket.length) ordered.push(bucket.shift());
      if (!bucket.length) buckets.delete(key);
    }
  }
  return ordered;
}

function updateStudyProgress() {
  const graded = questions.filter(isProgressQuestion);
  const done = questions.filter(question => {
    const record = state.records[question.id];
    return record?.parked || record?.lastResult === "correct" || record?.lastResult === "self-assessed";
  }).length;
  const due = questions.filter(question => isDue(question) && eligible(question, "practice")).length;
  const recallAttempts = graded.reduce(
    (sum, question) => sum + (Number(state.records[question.id]?.recallAttempts) || 0),
    0
  );
  const recallCorrect = graded.reduce(
    (sum, question) => sum + (Number(state.records[question.id]?.recallCorrect) || 0),
    0
  );
  const recalledOnMultipleDays = graded.filter(
    question => state.records[question.id]?.recallStreak >= establishedRecallDays
  ).length;

  elements["daily-plan"].hidden = state.mode !== "practice";
  elements["questions-done"].textContent = `${done}/${questions.length}`;
  elements["daily-due"].textContent = due;
  elements["daily-recalled"].textContent = recalledOnMultipleDays;
  elements["daily-plan-progress"].max = Math.max(questions.length, 1);
  elements["daily-plan-progress"].value = done;
  const overall = `${done} of ${questions.length} questions done (correct, known, or parked).`;
  const accuracy = recallAttempts
    ? `${recallCorrect} of ${recallAttempts} recall attempts correct (${Math.round((100 * recallCorrect) / recallAttempts)}%).`
    : "No scored recall attempts yet.";
  elements["daily-plan-detail"].textContent = `${overall} ${accuracy}`;
}

function dueDateFor(days, recallStreak) {
  const candidate = localDay(calendarDate(state.day, days));
  if (
    recallStreak < establishedRecallDays &&
    consolidationDay &&
    state.day < consolidationDay &&
    candidate > consolidationDay
  )
    return consolidationDay;
  return candidate;
}

function scheduleReview(record, hard) {
  const alreadyReviewedToday = record.lastReviewed === state.day;
  if (hard) {
    const tomorrow = dueDateFor(1, 0);
    record.recallStreak = 0;
    record.stage = 0;
    if (!alreadyReviewedToday || !record.due || tomorrow < record.due) record.due = tomorrow;
  } else if (!alreadyReviewedToday) {
    // Older records may have advanced their stage on several attempts on one day.
    record.recallStreak = (Number(record.recallStreak) || 0) + 1;
    const intervalIndex = Math.min(record.recallStreak - 1, intervals.length - 1);
    record.stage = Math.min(record.recallStreak, intervals.length - 1);
    const { mode, days } = state.reviewSettings;
    record.due =
      mode === "fixed"
        ? localDay(calendarDate(state.day, days))
        : dueDateFor(Math.min(intervals[intervalIndex], days), record.recallStreak);
  }
  record.lastReviewed = state.day;
  return record.due;
}

function eligible(question, mode) {
  const parked = Boolean(state.records[question.id]?.parked);
  return mode === "parked" ? parked : !parked;
}

function readyForStudy(question) {
  return eligible(question, "practice") && (isDue(question) || isUnseen(question));
}

function lecturePage(question) {
  const lecture = question.lecture;
  const explanationLecture = question.slideLecture ?? lecture;
  const promptLecture = question.slideSourceLecture ?? explanationLecture;
  if (promptLecture === lecture && question.slideSourcePage) return question.slideSourcePage;
  if (explanationLecture === lecture && question.page) return question.page;
  const additionalPages = (question.additionalSlideSources || [])
    .filter(source => source.lecture === lecture)
    .map(source => source.page);
  return additionalPages.length ? Math.min(...additionalPages) : Number.MAX_SAFE_INTEGER;
}

function compareLectures(a, b) {
  const lectureA = a.lecture > 0 ? a.lecture : Number.MAX_SAFE_INTEGER;
  const lectureB = b.lecture > 0 ? b.lecture : Number.MAX_SAFE_INTEGER;
  return lectureA - lectureB;
}

function orderNewQuestions(unseen) {
  if (state.questionOrder !== "shuffle") {
    return unseen.sort((a, b) => compareLectures(a, b) || lecturePage(a) - lecturePage(b));
  }
  for (let index = unseen.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [unseen[index], unseen[other]] = [unseen[other], unseen[index]];
  }
  return unseen.sort(compareLectures);
}

function updateSavedStudyOrder(session) {
  if (session.questionOrder === state.questionOrder) return;
  if (!session.questionOrder && session.lectureOrdered && state.questionOrder === "slide") {
    session.questionOrder = "slide";
    return;
  }
  const positions = [];
  const unseen = [];
  const start = session.index + (session.feedback ? 1 : 0);
  for (let index = start; index < session.items.length; index += 1) {
    const item = session.items[index];
    const question = questionById.get(item.id);
    if (!item.retry && question && isUnseen(question) && eligible(question, "practice")) {
      positions.push(index);
      unseen.push(question);
    }
  }
  orderNewQuestions(unseen);
  positions.forEach((index, offset) => {
    session.items[index] = { id: unseen[offset].id, retry: false };
  });
  session.questionOrder = state.questionOrder;
}

function startPracticeSession() {
  const available = scopedQuestions().filter(readyForStudy);
  const due = diversify(available.filter(isDue));
  const unseen = orderNewQuestions(available.filter(question => !isDue(question)));
  const dueDate = question => state.records[question.id].due || state.day;
  due.sort((a, b) => dueDate(a).localeCompare(dueDate(b)));
  const items = [];
  for (let index = 0; index < Math.max(due.length, unseen.length); index += 1) {
    if (due[index]) items.push({ id: due[index].id, retry: false });
    if (unseen[index]) items.push({ id: unseen[index].id, retry: false });
  }

  const session = {
    continuous: true,
    questionOrder: state.questionOrder,
    retryDelay,
    items,
    index: 0,
    selected: null,
    feedback: null
  };
  prioritizeRequestedReviews(session);
  state.sessions[currentKey()] = session;
  return session;
}

function prioritizeRequestedReviews(session) {
  const current = session.items[session.index];
  const inProgress = !session.feedback && current?.optionOrder && availableInSession(current);
  const requested = scopedQuestions()
    .filter(
      question =>
        eligible(question, "practice") &&
        reviewRequested(state.records[question.id]) &&
        !(inProgress && question.id === current.id)
    )
    .sort((a, b) => state.records[a.id].reviewRequestedAt - state.records[b.id].reviewRequestedAt);
  if (!requested.length) return;
  const ids = new Set(requested.map(question => question.id));
  const pending = session.index + Number(Boolean(session.feedback || inProgress));
  const next = session.items[pending];
  const items = requested.map(question => (next?.id === question.id ? next : { id: question.id, retry: false }));
  const remaining = session.items.slice(pending).filter(item => !ids.has(item.id));
  session.items = [...session.items.slice(0, pending), ...items, ...remaining];
}

function sessionForCurrentMode() {
  const session = state.sessions[currentKey()];
  if (!session || (state.mode === "practice" && !session.continuous)) return startPracticeSession();
  if (session.retryDelay !== retryDelay || !state.reviewSettings.retry) {
    const firstPending = session.index + Number(Boolean(session.feedback));
    if (session.items.slice(firstPending).some(item => item.retry)) {
      session.items = session.items.filter((item, index) => index < firstPending || !item.retry);
    }
    session.retryDelay = retryDelay;
  }
  if (state.mode === "parked") return session;
  if (session.index < session.items.length) {
    updateSavedStudyOrder(session);
    prioritizeRequestedReviews(session);
    return session;
  }
  if (session.items.length || scopedQuestions().some(readyForStudy)) return startPracticeSession();
  return session;
}

function currentSession() {
  changeDay();
  return state.sessions[currentKey()] || sessionForCurrentMode();
}

function clearQuestionDraft(questionId, session) {
  const existing = state.drafts?.[questionId];
  if (questionId && (!existing?.cleared || session?.response)) {
    const question = questionById.get(questionId);
    state.drafts ||= {};
    state.drafts[questionId] = {
      text: "",
      cleared: true,
      updatedAt: systemClock.preciseNow(),
      writer: draftWriterId,
      signature: question ? bankIdentity({ id: question.id, question }) : existing?.signature || ""
    };
  }
  if (session) session.response = "";
}

function refreshBeforeAction() {
  const { sampling, examSamples } = store.sampling();
  const outcome = store.reconcile();
  if (
    !state ||
    outcome === "reconfigured" ||
    outcome === "stale" ||
    store.isStale() ||
    sampling.enabled !== store.sampling().sampling.enabled ||
    examSamples.enabled !== store.sampling().examSamples.enabled
  ) {
    if (outcome !== "same") render();
    return true;
  }
  if (parkedQuestionWasUnparked()) {
    closeParkedQuestion();
    return true;
  }
  changeDay();
  return false;
}

function nextQuestion(session) {
  const entry = session.items[session.index];
  if (entry) clearQuestionDraft(entry.id, session);
  session.index += 1;
  session.selected = null;
  session.feedback = null;
  session.openPeekId = null;
  session.response = "";
  if (elements["recall-response"]) elements["recall-response"].value = "";
}

function availableInSession(item) {
  const question = questionById.get(item.id);
  if (!question) return false;
  return state.mode === "parked" || item.retry ? eligible(question, state.mode) : readyForStudy(question);
}

function skipUnavailable(session) {
  if (session.feedback) return;
  while (session.index < session.items.length) {
    const item = session.items[session.index];
    if (availableInSession(item)) return;
    nextQuestion(session);
  }
}

function makeSourceLink(label, href) {
  const link = document.createElement("a");
  link.className = "source-link";
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  return link;
}

function appendSourceLink(container, label, href) {
  container.replaceChildren(makeSourceLink(label, href));
}

function appendAdditionalSlides(sources) {
  const container = elements["additional-source"];
  container.replaceChildren();
  for (const [index, source] of sources.entries()) {
    if (index) container.append(document.createTextNode(" · "));
    const name = lectureDisplayName(source.lecture);
    const title = source.title || `${name}, PDF page ${source.page}`;
    const href = sourcePath("slides", source.lecture, `slides/L${source.lecture}.pdf`) + `#page=${source.page}`;
    const link = makeSourceLink(title, href);
    container.append(link);
  }
  elements["additional-source-row"].hidden = !sources.length;
}

function addCitation(question, adaptedExam) {
  const originTextNode = elements.origin;
  originTextNode.textContent = adaptedExam
    ? `Adapted from ${course.paperNames[question.paper] || question.paper} · Q${question.number}`
    : originText(question);
  const lecture = Number(question.slideLecture ?? question.lecture);
  if (question.page) {
    const name = lectureDisplayName(lecture);
    const title = question.slideTitle ? `${name} · ${question.slideTitle}` : `${name} · PDF page ${question.page}`;
    appendSourceLink(
      elements["lecture-source"],
      title,
      sourcePath("slides", lecture, `slides/L${lecture}.pdf`) + `#page=${question.page}`
    );
  } else {
    elements["lecture-source"].textContent =
      question.slideTitle ||
      (question.lecture === 0
        ? "Historical exam material; no current deck page."
        : "No current lecture slide page recorded.");
  }
  const sourcePage = question.slideSourcePage;
  const sourceLecture = Number(question.slideSourceLecture ?? question.slideLecture ?? question.lecture);
  const sameSlide = sourcePage && Number(sourcePage) === Number(question.page) && sourceLecture === lecture;
  elements["prompt-source-row"].hidden = !sourcePage || sameSlide;
  if (sourcePage && !sameSlide) {
    appendSourceLink(
      elements["prompt-source"],
      question.slideSourceTitle || `${lectureDisplayName(sourceLecture)} · PDF page ${sourcePage}`,
      sourcePath("slides", sourceLecture, `slides/L${sourceLecture}.pdf`) + `#page=${sourcePage}`
    );
  }
  appendAdditionalSlides(question.additionalSlideSources || []);
  const isOriginal = question.kind === "original" && question.paper;
  elements["exam-source-label"].textContent = adaptedExam ? "Original exam page" : "Exam page";
  elements["exam-source-row"].hidden = !isOriginal || !question.examPage;
  elements["key-source-row"].hidden = !isOriginal || !question.keyPage || adaptedExam;
  if (isOriginal && question.examPage)
    appendSourceLink(
      elements["exam-source"],
      `${course.paperNames[question.paper] || question.paper}, PDF page ${question.examPage}`,
      sourcePath("papers", question.paper, `papers/${encodeURIComponent(question.paper)}.pdf`) +
        `#page=${question.examPage}`
    );
  if (isOriginal && question.keyPage)
    appendSourceLink(
      elements["key-source"],
      `${course.paperNames[question.paper] || question.paper}, PDF page ${question.keyPage}`,
      sourcePath("papers", question.paper, `papers/${encodeURIComponent(question.paper)}.pdf`) +
        `#page=${question.keyPage}`
    );
  elements["context-source-row"].hidden = !question.contextUrl;
  if (question.contextUrl) {
    const video = /(?:youtube\.com|youtu\.be)/i.test(question.contextUrl);
    appendSourceLink(
      elements["context-source"],
      question.contextTitle || (video ? "Watch the related video" : "Open related exercise"),
      question.contextUrl
    );
  }
}

function shuffleOptionOrder(options) {
  const order = [];
  const pinned = [];
  for (const [index, option] of options.entries()) {
    (/^(All|None) of the above\b/i.test(option) ? pinned : order).push(index);
  }
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [order[other], order[index]];
  }
  return [...order, ...pinned];
}

function displayOptionOrder(question, session, entry) {
  if (session.history || (session.feedback && !entry.optionOrder)) {
    return question.options.map((_, index) => index);
  }
  entry.optionOrder ??= shuffleOptionOrder(question.options);
  return entry.optionOrder;
}

function makeOption(question, index, position, session) {
  const row = document.createElement("div");
  row.className = "choice";
  const checked = selectedOption(session) === index;
  const answered = Boolean(session.feedback);
  const choice = document.createElement(answered ? "div" : "button");
  choice.className = "choice-row";
  if (!answered) {
    choice.type = "button";
    choice.dataset.answer = String(index);
    choice.dataset.position = String(position + 1);
    if (preferences.get("shortcuts") && position < 5) choice.setAttribute("aria-keyshortcuts", String(position + 1));
  }
  const letter = document.createElement("span");
  letter.className = "choice-letter";
  letter.setAttribute("aria-hidden", "true");
  letter.textContent =
    session.history || (answered && !session.items[session.index].optionOrder)
      ? String.fromCharCode(65 + index)
      : String(position + 1);
  const copy = document.createElement("span");
  copy.className = "choice-text";
  copy.textContent = question.options[index];
  choice.append(letter, copy);
  if (answered && question.answer !== null) {
    const disputed = Boolean(question.disputed);
    const isCorrect = index === question.answer;
    const isSelected = checked;
    if (isCorrect || isSelected) {
      choice.classList.add(isCorrect ? "choice-correct" : "choice-incorrect");
      const status = document.createElement("span");
      status.className = "choice-status";
      if (disputed && isCorrect && isSelected) status.textContent = "Your choice · official key";
      else if (disputed && isCorrect) status.textContent = "Official key";
      else if (disputed && isSelected) status.textContent = "Your choice";
      else if (isCorrect && isSelected) status.textContent = "Your correct answer";
      else if (isCorrect) status.textContent = "Correct answer";
      else status.textContent = "Your answer";
      choice.append(status);
    }
  }
  row.append(choice);
  return row;
}

function renderRail() {
  modeButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.mode === state.mode)));
  elements["lecture-filter"].value = state.lecture;
  elements["origin-filter"].value = state.origin;
  elements["paper-filter"].value = state.paper;
  elements["question-order"].value = state.questionOrder;
  elements["filter-panel"].hidden = state.mode === "settings" || state.mode === "parked";
  elements["daily-plan-details"].hidden = state.mode === "settings" || state.mode === "parked";
  const active = [state.lecture, state.origin, state.paper].filter(value => value !== "all").length;
  elements["filter-summary"].textContent = active ? `Filters (${active} active)` : "Filters";
  updateParkedCount();
}

function updateParkedCount() {
  const parked = questions.filter(item => state.records[item.id]?.parked).length;
  elements["parked-count"].textContent = parked;
  elements["parked-count"].hidden = !parked;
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

function referencedSlide() {
  return (
    elements["lecture-source"].firstElementChild ||
    (!elements["prompt-source-row"].hidden && elements["prompt-source"].firstElementChild) ||
    elements["additional-source"].firstElementChild
  );
}

function automaticSlidePreviewEnabled() {
  return preferences.get("slidePreview") ?? desktopSlideScreen.matches;
}

function slidePreviewAsset(href) {
  const match = /^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/.exec(href);
  if (!match) return null;
  const [, deck, page] = match;
  return { src: `slide-previews/${deck}-${page}.webp`, alt: `Lecture slide ${page}` };
}

function openSlideViewer(href, title, preview, ratio) {
  if (!preview || slideViewer.open) return;
  const image = elements["slide-viewer-image"];
  slideViewer.style.setProperty("--slide-ratio", ratio || 4 / 3);
  elements["slide-viewer-title"].textContent = title;
  elements["slide-viewer-pdf"].href = href;
  elements["slide-viewer-error"].hidden = true;
  image.hidden = false;
  image.alt = preview.alt;
  image.src = preview.src;
  slideViewer.showModal();
}

function renderSlidePreview(answered, peekOpen = false) {
  const image = elements["slide-preview-image"];
  const source =
    !elements["question-view"].hidden && (automaticSlidePreviewEnabled() || peekOpen) ? referencedSlide() : null;
  const href = source?.getAttribute("href");
  const preview = slidePreviewAsset(href);
  const figure = elements["slide-preview"];
  const expand = elements["expand-slide"];
  const peekVisible = Boolean(peekOpen && source);
  figure.hidden = !(peekVisible || (answered && preview));
  if (
    slideViewer.open &&
    !elements["quick-tour"].open &&
    (figure.hidden || href !== elements["slide-viewer-pdf"].getAttribute("href"))
  )
    slideViewer.close();
  elements["question-form"].classList.toggle("with-slide-preview", answered && !figure.hidden);
  elements["question-form"].classList.toggle("slide-peek-open", peekVisible);
  elements["slide-peek-tools"].hidden = !peekVisible;
  if (peekVisible) {
    if (figure.nextElementSibling !== elements["question-inputs"]) elements["question-inputs"].before(figure);
  } else if (figure !== elements["question-form"].lastElementChild) {
    elements["question-form"].append(figure);
  }
  if (!source) {
    image.removeAttribute("src");
    expand.hidden = true;
    return;
  }

  const label = elements["slide-preview-label"];
  label.textContent = source.textContent;
  label.title = source.textContent;
  elements["slide-preview-link"].href = href;
  elements["slide-preview-image-link"].href = href;
  if (!preview) {
    image.removeAttribute("src");
    image.hidden = true;
  } else if (image.getAttribute("src") !== preview.src) {
    image.hidden = false;
    image.alt = preview.alt;
    image.src = preview.src;
  }
  expand.hidden = figure.hidden || image.hidden;
  elements["slide-preview-unavailable"].hidden = !image.hidden;
}

function applySlidePreviewPreference() {
  const saved = preferences.get("slidePreview");
  elements["settings-slide-preview"].value = saved === null ? "auto" : String(saved);
  document.body.classList.toggle("slide-preview-enabled", automaticSlidePreviewEnabled());
  renderSlidePreview(!elements.feedback.hidden, !elements["slide-peek-tools"].hidden);
}

function selectedOption(session) {
  return session.feedback?.sample > 1 ? session.feedback.sampleSelected : session.selected;
}

function samplingEnabledFor(question) {
  return store.sampling().sampling.enabled && (question?.kind !== "original" || store.sampling().examSamples.enabled);
}

function studySampleNumber(question, session) {
  if (!scenarioVariants.has(question.id) || state.mode !== "practice" || tour.open) return 0;
  if (session.feedback) return session.feedback.sample || 0;
  const entry = session.items[session.index];
  if (!entry || entry.id !== question.id) return 0;
  const correct = state.records[question.id]?.recallCorrect;
  const nextSample = Number.isSafeInteger(correct) && correct >= 0 ? (correct % 3) + 1 : 1;
  const previousSample = entry.sampleNumber ?? entry.sample ?? 0;
  const sampleNumber = samplingEnabledFor(question) ? (entry.sampleNumber ?? nextSample) : 0;
  if (sampleNumber !== previousSample && (sampleNumber > 1 || previousSample > 1)) {
    delete entry.optionOrder;
  }
  // Older open attempts may still have a sample chosen from the total attempt count.
  delete entry.sample;
  entry.sampleNumber = sampleNumber;
  return sampleNumber;
}

function sampleQuestion(question, sampleNumber) {
  const sample = scenarioVariants.get(question.id)?.[sampleNumber - 2];
  if (!sample) return question;
  const { stem, options, answer, explanation } = sample;
  return { ...question, stem, options, answer, explanation };
}

function setSampleFeedback(session, sampleNumber) {
  if (!sampleNumber) return;
  session.feedback.sample = sampleNumber;
  if (sampleNumber > 1) {
    session.feedback.sampleTitle = session.feedback.title;
    session.feedback.title = "Practice sample completed";
    session.feedback.sampleSelected = session.selected;
    session.selected = null;
  }
}

function recordedPractices(record) {
  const recent = Object.values(record.activityByDay || {}).reduce((total, day) => total + Object.keys(day).length, 0);
  return Math.max(record.practiceCount || 0, record.recallAttempts || 0, recent, Number(Boolean(record.firstSeen)));
}

function renderCardStats(question, session) {
  const row = elements["card-stats"];
  const record = state.records[question.id];
  const practices = record ? recordedPractices(record) : 0;
  row.hidden = !practices;
  if (!practices) return;
  const stats = [`${practices} ${practices === 1 ? "practice" : "practices"}`];
  const attempts = record.recallAttempts || 0;
  if (attempts && !isUnscored(question)) {
    const correct = record.recallCorrect || 0;
    stats.push(
      `${correct}/${attempts} ${isFreeResponse(question) ? "marked known" : "correct"} (${recallAccuracy({ correct, attempts })})`
    );
  }
  if (state.mode === "practice" && session.feedback && !session.feedback.awaitingSelfRating && !record.parked) {
    if (reviewRequested(record)) stats.push("Review due now");
    else if (record.due > state.day) stats.push(`Review ${shortDayFormatter.format(calendarDate(record.due))}`);
  }
  row.replaceChildren(
    ...stats.map(label => {
      const item = document.createElement("span");
      item.textContent = label;
      return item;
    })
  );
}

function renderQuestion(question, session, entry) {
  const sampleNumber = studySampleNumber(question, session);
  question = sampleQuestion(question, sampleNumber);
  const optionOrder = displayOptionOrder(question, session, entry);
  const adaptedExam = question.kind === "original" && sampleNumber > 1;
  const examWording = elements["exam-wording"];
  examWording.hidden = question.kind !== "original";
  examWording.textContent = adaptedExam ? "Modified" : "Original wording";
  examWording.toggleAttribute("data-modified", adaptedExam);
  const sampleBadge = elements["sample-status"];
  sampleBadge.hidden = !sampleNumber;
  sampleBadge.textContent = sampleNumber ? `${adaptedExam ? "Practice sample" : "Sample"} ${sampleNumber}/3` : "";
  const status = elements["question-status"];
  const assisted = state.pendingPeeks[question.id] === true;
  status.hidden = Boolean(session.feedback);
  if (!status.hidden) {
    const repeated = entry.retry || !isUnseen(question);
    status.textContent = assisted ? "Assisted" : entry.retry ? "Retry" : repeated ? "Review" : "New";
    status.toggleAttribute("data-repeat", assisted || repeated);
  }
  const page = lecturePage(question);
  elements["lecture-label"].textContent =
    question.lecture > 0
      ? `Lecture ${question.lecture}${page < Number.MAX_SAFE_INTEGER ? ` · Slide ${page}` : ""}`
      : "Historical exam material";
  addCitation(question, adaptedExam);
  renderCardStats(question, session);
  elements["question-title"].textContent = question.stem;
  elements["figure-wrap"].hidden = !question.figure;
  if (question.figure) {
    elements["question-figure"].src = figureSource(question);
    elements["question-figure"].alt = question.figureAlt || "Question illustration";
    elements["figure-caption"].textContent = question.figureCaption || "";
    elements["figure-caption"].hidden = !question.figureCaption;
  }
  const freeResponse = isFreeResponse(question);
  const answered = Boolean(session.feedback);
  elements["choices"].hidden = freeResponse || answered;
  elements["recall-box"].hidden = !freeResponse || answered;
  const responseDraft = state.drafts?.[question.id];
  elements["recall-response"].value = responseDraft?.cleared ? "" : (responseDraft?.text ?? session.response ?? "");
  if (!answered) {
    elements["choices"].replaceChildren(
      elements["choices-legend"],
      ...optionOrder.map((index, position) => makeOption(question, index, position, session))
    );
  } else {
    elements["choices"].replaceChildren(elements["choices-legend"]);
  }
  const unscored = isUnscored(question);
  const canPeek = !answered && Boolean(referencedSlide());
  const peekOpen = canPeek && session.openPeekId === question.id;
  const unknownChoice = elements["unknown-choice"];
  const helpKey = question.options.length === 5 ? "6" : "5";
  elements["unknown-key"].textContent = helpKey;
  elements["assisted-reveal-key"].textContent = helpKey;
  if (preferences.get("shortcuts")) unknownChoice.setAttribute("aria-keyshortcuts", helpKey);
  unknownChoice.hidden = answered || peekOpen || (freeResponse && !canPeek);
  if (canPeek) {
    unknownChoice.setAttribute("aria-controls", "slide-preview");
    unknownChoice.setAttribute("aria-expanded", String(peekOpen));
  } else {
    unknownChoice.removeAttribute("aria-controls");
    unknownChoice.removeAttribute("aria-expanded");
  }
  elements["unknown-label"].textContent =
    canPeek && assisted
      ? "Show slide again"
      : canPeek
        ? "Practice with slide"
        : unscored
          ? "Reveal answer"
          : "I don’t know";
  elements["assisted-reveal"].hidden = answered || freeResponse || !assisted;
  const revealWithHelpKey = peekOpen && !elements["assisted-reveal"].hidden;
  elements["assisted-reveal-key"].hidden = !revealWithHelpKey;
  if (revealWithHelpKey && preferences.get("shortcuts"))
    elements["assisted-reveal"].setAttribute("aria-keyshortcuts", helpKey);
  else elements["assisted-reveal"].removeAttribute("aria-keyshortcuts");
  elements["slide-peek-note"].textContent =
    unscored || state.mode === "parked"
      ? "Read the slide, then try the question."
      : "No score. You’ll see this question again.";
  elements["reveal-response"].hidden = answered || !freeResponse;
  elements["review-again"].hidden = !canReviewAgain(question, session);
  elements["next-question"].hidden =
    session.history === true || !answered || Boolean(session.feedback.awaitingSelfRating);
  const lastParked =
    state.mode === "parked" && !session.items.slice(session.index + 1).some(item => state.records[item.id]?.parked);
  elements["next-question"].textContent = lastParked ? "Back to Parked" : "Next question";
  elements["park-question"].textContent = state.mode === "parked" ? "Unpark question" : "Park for later";
  elements["park-question"].hidden = session.history === true || Boolean(session.feedback?.awaitingSelfRating);
  if (answered) renderFeedback(question, session, entry, optionOrder);
  else clearFeedback();
  renderSlidePreview(answered, peekOpen);
}

function explanationForDisplay(question, optionOrder) {
  const number = letter => optionOrder.indexOf(letter.charCodeAt(0) - 65) + 1;
  const explanation = question.explanation.replace(
    /(\b[Oo]ptions? )([A-E])(?: (and|or) ([A-E]))?\b/g,
    (text, label, first, join, second) =>
      !number(first) || (second && !number(second))
        ? text
        : `${label}${number(first)}${second ? ` ${join} ${number(second)}` : ""}`
  );
  if (question.id === "W23-24") {
    return explanation
      .replace("novelty in C", `novelty in option ${number("C")}`)
      .replace("B captures the three activities", `Option ${number("B")} captures the three activities`);
  }
  if (question.id === "S25-1") {
    return explanation.replace("Both B and C", `Both options ${number("B")} and ${number("C")}`);
  }
  return explanation;
}

function renderFeedback(question, session, entry, optionOrder) {
  const feedback = session.feedback;
  const selected = selectedOption(session);
  elements.feedback.hidden = false;
  const gradedChoice = !feedback.assisted && selected !== null && !isUnscored(question);
  elements["feedback-title"].classList.toggle("incorrect", gradedChoice && Boolean(feedback.hard));
  elements["feedback-title"].classList.toggle("correct", gradedChoice && selected === question.answer);
  elements["feedback-title"].textContent = feedback.sampleTitle || feedback.title;
  const visibleOptions = optionOrder.flatMap((index, position) =>
    session.history || question.answer === null || index === selected || index === question.answer
      ? [makeOption(question, index, position, session)]
      : []
  );
  elements["feedback-answers"].replaceChildren(...visibleOptions);
  elements["feedback-answers"].hidden = !visibleOptions.length;
  const response = isFreeResponse(question) ? session.response?.trim() : "";
  elements["written-answer"].hidden = !response;
  elements["written-answer-text"].textContent = response || "";
  elements.explanation.textContent = entry.optionOrder
    ? explanationForDisplay(question, optionOrder)
    : question.explanation;
  elements["explanation-label"].hidden = !isFreeResponse(question);
  elements["explanation-label"].textContent = isFreeResponse(question) ? "Expected response" : "";
  elements["dispute-note"].hidden = !question.disputed;
  elements["dispute-note"].textContent = question.disputed
    ? question.disputeNote ||
      "The official key conflicts with the lecture source. The official answer is shown here, but this item is not scored and does not affect progress."
    : "";
  if (feedback.awaitingSelfRating) {
    elements["self-rating"].hidden = false;
    elements["schedule"].textContent =
      "Compare your response with the expected response, then choose how soon to review it.";
  } else {
    elements["self-rating"].hidden = true;
    elements["schedule"].textContent = feedback.schedule || "";
  }
}

function clearFeedback() {
  elements.feedback.hidden = true;
  elements["feedback-answers"].replaceChildren();
  elements["feedback-answers"].hidden = true;
  elements["written-answer"].hidden = true;
  elements["self-rating"].hidden = true;
  for (const id of [
    "feedback-title",
    "written-answer-text",
    "explanation",
    "explanation-label",
    "dispute-note",
    "schedule"
  ]) {
    elements[id].textContent = "";
  }
}

function markSeen(question, entry) {
  const record = (state.records[question.id] ||= {});
  record.practiceCount = recordedPractices(record) + 1;
  if (state.mode === "practice") {
    const type = entry.retry ? "retry" : record.firstSeen ? "recall" : "new";
    const id = `${draftWriterId}-${(++studyAttemptSequence).toString(36)}`;
    record.activityByDay = mergeStudyActivity(record.activityByDay, { [state.day]: { [id]: type } });
  }
  if (!record.firstSeen) {
    record.firstSeen = state.day;
    record.firstSeenDay = state.day;
  }
  if (record.lastResult === "incorrect") record.everIncorrect = true;
  record.syncReviewedAt = nextStamp(systemClock.now(), record.syncReviewedAt || 0, record.reviewRequestedAt || 0);
  return record;
}

function saveProgress(question, entry, hard, result) {
  if (!isProgressQuestion(question)) return;
  const record = markSeen(question, entry);
  record.recallAttempts = (Number(record.recallAttempts) || 0) + 1;
  if (result === "correct" || result === "self-assessed")
    record.recallCorrect = (Number(record.recallCorrect) || 0) + 1;
  if (result === "incorrect") record.everIncorrect = true;
  if (!isFreeResponse(question) && !record.firstRecallByDay?.[state.day]) {
    record.firstRecallByDay = mergeFirstRecalls(record.firstRecallByDay, {
      [state.day]: [record.syncReviewedAt, result === "correct"]
    });
  }
  scheduleReview(record, hard);
  record.lastResult = result;
}

function addRetry(session, entry) {
  if (entry.retry || !state.reviewSettings.retry) return false;
  let intervening = 0;
  let index = session.index + 1;
  for (; index < session.items.length && intervening < retryDelay; index += 1) {
    if (availableInSession(session.items[index])) intervening += 1;
  }
  if (intervening >= minimumRetryDelay) {
    session.items.splice(index, 0, { id: entry.id, retry: true });
    return true;
  }
  return false;
}

function canReviewAgain(question, session) {
  const record = state.records[question.id];
  const selected = selectedOption(session);
  return (
    state.mode === "practice" &&
    session.feedback &&
    !session.feedback.assisted &&
    selected !== null &&
    selected === question.answer &&
    record &&
    !record.parked
  );
}

function reviewCorrectAnswerAgain() {
  if (state?.mode !== "practice") return;
  const displayedSession = state.sessions[currentKey()];
  const displayedId = displayedSession?.items[displayedSession.index]?.id;
  if (!displayedId || !displayedSession.feedback) return;
  if (refreshBeforeAction()) return;
  const session = currentSession();
  const entry = session.items[session.index];
  if (entry?.id !== displayedId) return;
  const canonical = questionById.get(displayedId);
  const question = canonical && sampleQuestion(canonical, studySampleNumber(canonical, session));
  if (!question || !canReviewAgain(question, session)) return;

  const record = state.records[question.id];
  scheduleReview(record, true);
  record.lastResult = "needs-review";
  record.syncReviewedAt = nextStamp(systemClock.now(), record.syncReviewedAt || 0);
  elements.announcement.textContent = addRetry(session, entry)
    ? "Review again later in this session."
    : "Review again tomorrow.";
  nextQuestion(session);
  render("question-title");
  sync.queue();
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
  const sample = sampleQuestion(tourSampleQuestion, tourSampleNumber);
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
  render();
  tourHighlighted?.setAttribute("data-tour-highlight", "");
  elements["tour-title"].focus({ preventScroll: true });
  tour.scrollTop = 0;
  if (tourHighlighted) tourHighlighted.scrollIntoView({ block: "start", behavior: "instant" });
  else window.scrollTo({ top: tourScrollY, behavior: "instant" });
}

function openQuickTour(opener = null) {
  if (!state || tour.open || document.querySelector("dialog[open]")) return;
  const exampleId = scenarioVariants.has(course.tour.sampleQuestionId)
    ? course.tour.sampleQuestionId
    : scenarioVariants.keys().next().value;
  tourSampleQuestion = questionById.get(exampleId);
  tourSections = allTourSections.filter(
    section => tourSampleQuestion || section.dataset.tourTarget !== "sample-settings"
  );
  tourSampleNumber = 1;
  if (tourSampleQuestion) renderTourSample();
  tourOpener = opener;
  tourScrollY = window.scrollY;
  tourDevicePanelWasOpen = elements["progress-tools"].open;
  const answers = tourAnswers;
  tourAnswers = shuffleOptionOrder(answers.map(button => button.textContent)).map(index => answers[index]);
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
  render();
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

function finishAssistedAttempt(question, session, entry, sampleNumber = 0) {
  if (state.pendingPeeks[question.id] !== true) return false;
  delete state.pendingPeeks[question.id];
  session.openPeekId = null;
  const record = markSeen(question, entry);
  record.lastResult = "assisted";
  let schedule = "";
  if (isProgressQuestion(question)) {
    record.due = dueDateFor(1, record.recallStreak || 0);
    if (session.continuous) {
      schedule = addRetry(session, entry)
        ? "Try it from memory after 10–15 other questions."
        : "Try it from memory tomorrow.";
    }
  }
  session.feedback = { title: "Practiced with slide", assisted: true, schedule };
  setSampleFeedback(session, sampleNumber);
  render("feedback-title");
  sync.queue();
  return true;
}

function submitAnswer(selected) {
  if (refreshBeforeAction()) return;
  const session = currentSession();
  const entry = session.items[session.index];
  const canonical = entry && questionById.get(entry.id);
  if (!canonical || isFreeResponse(canonical) || session.feedback) return;
  const sampleNumber = studySampleNumber(canonical, session);
  const question = sampleQuestion(canonical, sampleNumber);
  if (selected !== null && (!Number.isInteger(selected) || selected < 0 || selected >= question.options.length)) return;
  session.selected = selected;
  if (finishAssistedAttempt(question, session, entry, sampleNumber)) return;
  if (isUnscored(question)) {
    markSeen(question, entry);
    session.feedback = {
      title: question.disputed ? "Official key · disputed question" : "Self-study question",
      schedule: "This question is ungraded."
    };
    render("feedback-title");
    sync.queue();
    return;
  }
  const unknown = selected === null;
  const correct = !unknown && selected === question.answer;
  const hard = !correct;
  saveProgress(question, entry, hard, correct ? "correct" : unknown ? "needs-review" : "incorrect");
  if (hard && (session.continuous || !unknown)) addRetry(session, entry);
  session.feedback = { title: unknown ? "Answer revealed" : correct ? "Correct" : "Incorrect", hard };
  setSampleFeedback(session, sampleNumber);
  render("feedback-title");
  sync.queue();
}

function revealExpectedResponse() {
  if (refreshBeforeAction()) return;
  const session = currentSession();
  const entry = session.items[session.index];
  const question = entry && questionById.get(entry.id);
  if (!question || !isFreeResponse(question) || session.feedback) return;
  session.response = elements["recall-response"].value;
  if (finishAssistedAttempt(question, session, entry)) return;
  const awaitingSelfRating = Boolean(question.selfAssess && !question.ungraded && !question.disputed);
  session.feedback = {
    awaitingSelfRating,
    title: awaitingSelfRating ? "Compare your response" : "Self-study question",
    hard: false,
    schedule: awaitingSelfRating ? "" : "No score or spaced-review progress is recorded for this self-study item."
  };
  if (!awaitingSelfRating) markSeen(question, entry);
  render("feedback-title");
  if (!awaitingSelfRating) sync.queue();
}

function finishSelfAssessment(rating) {
  if (refreshBeforeAction()) return;
  const session = currentSession();
  const entry = session.items[session.index];
  const question = entry && questionById.get(entry.id);
  if (!question || !session.feedback?.awaitingSelfRating) return;
  const hard = rating === "hard";
  saveProgress(question, entry, hard, hard ? "needs-review" : "self-assessed");
  if (hard) addRetry(session, entry);
  nextQuestion(session);
  render("question-title");
  sync.queue();
}

function renderEmpty() {
  const title = elements["empty-title"];
  const message = elements["empty-message"];
  const matching = scopedQuestions();
  elements["empty-action"].hidden = true;
  if (!questions.length) {
    title.textContent = "Question bank unavailable";
    message.textContent = "This copy has no questions.";
    return;
  }
  if (!matching.length) {
    title.textContent = "No questions match";
    message.textContent = "Choose another lecture, origin or exam paper.";
  } else {
    const active = matching.filter(question => eligible(question, "practice"));
    if (active.length) {
      const nextDue = active
        .map(question => state.records[question.id]?.due)
        .filter(due => due && due > state.day)
        .sort()[0];
      title.textContent = "Caught up for now";
      message.textContent = nextDue
        ? `Next review on ${dayFormatter.format(calendarDate(nextDue))}.`
        : "You’ve seen every available question in this selection.";
      const earlyCount = tomorrowReviews().length;
      if (earlyCount) {
        elements["empty-action"].textContent =
          earlyCount === 1 ? "Review tomorrow’s card" : `Review tomorrow’s cards (${earlyCount})`;
        elements["empty-action"].hidden = false;
      }
    } else {
      title.textContent = "All matching questions are parked";
      message.textContent = "Open Parked to review or unpark them, or change your filters.";
    }
  }
}

function historyResultLabel(record) {
  return (
    {
      correct: "Correct",
      incorrect: "Incorrect",
      "needs-review": "Needs review",
      "self-assessed": "Self-assessed",
      assisted: "Practiced with slide"
    }[record.lastResult] || "Seen"
  );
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

function progressStatus(question) {
  const record = state.records[question.id];
  if (record?.parked) return "parked";
  if (isUnseen(question)) return "new";
  if (isDue(question)) return "due";
  if (isUnscored(question)) return "ungraded";
  return record.recallStreak >= establishedRecallDays ? "recalled" : "learning";
}

function progressStats(cards) {
  const stats = { seen: 0, due: 0, attempts: 0, correct: 0, repeated: 0, recalled: 0 };
  for (const question of cards) {
    const record = state.records[question.id];
    if (!record) continue;
    if (record.firstSeen) stats.seen += 1;
    if (!record.parked && isDue(question)) stats.due += 1;
    const attempts = Number(record.recallAttempts) || 0;
    stats.attempts += attempts;
    stats.correct += Number(record.recallCorrect) || 0;
    if (attempts >= 2) stats.repeated += 1;
    if (record.recallStreak >= establishedRecallDays) stats.recalled += 1;
  }
  return stats;
}

function recallAccuracy(stats) {
  return stats.attempts ? `${Math.round((100 * stats.correct) / stats.attempts)}%` : "—";
}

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

function renderRecallTrend(cards) {
  const byDay = new Map();
  for (let offset = 1 - recallTrendDays; offset <= 0; offset += 1) {
    const day = localDay(calendarDate(state.day, offset));
    byDay.set(day, { day, attempts: 0, correct: 0, cards: 0, new: 0, recall: 0, retry: 0 });
  }
  const recent = { attempts: 0, correct: 0 };
  const today = [];
  const activity = preferences.get("chartView") === "activity";
  for (const question of cards) {
    const record = state.records[question.id];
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
      if (day === state.day) today.push(value);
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
        recallSeries.push([String(attempts), { day: state.day, time, attempts, correct: recent.correct }]);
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

function renderProgressStats(cards) {
  const stats = progressStats(cards);
  elements["history-seen"].textContent = `${stats.seen} / ${cards.length}`;
  elements["history-accuracy"].textContent = recallAccuracy(stats);
  elements["history-accuracy"].title = stats.attempts
    ? `${stats.correct} of ${stats.attempts} scored attempts correct`
    : "No scored attempts yet";
  elements["history-repeat"].textContent = stats.repeated;
  elements["history-recalled"].textContent = stats.recalled;
  renderRecallTrend(cards);

  const lectures = new Map();
  for (const question of cards) {
    if (!lectures.has(question.lecture)) lectures.set(question.lecture, []);
    lectures.get(question.lecture).push(question);
  }
  elements["history-lectures"].hidden = lectures.size < 2;
  const orderedLectures = [...lectures].sort(([left], [right]) => (left || Infinity) - (right || Infinity));
  elements["history-lecture-rows"].replaceChildren(
    ...orderedLectures.map(([lecture, group]) => {
      const stats = progressStats(group);
      const row = document.createElement("tr");
      const title = document.createElement("th");
      title.scope = "row";
      title.textContent = lectureDisplayName(lecture);
      row.append(title);
      for (const value of [`${stats.seen}/${group.length}`, stats.due, recallAccuracy(stats)]) {
        row.insertCell().textContent = value;
      }
      return row;
    })
  );
}

function renderHistoryList() {
  const cards = scopedQuestions();
  const select = elements["history-status"];
  const selected = select.value;
  elements["history-sort"].value = state.historySort;
  const query = elements["history-search"].value.trim().toLowerCase();
  const wrongOnly = elements["history-wrong"].checked;
  const counts = { seen: 0, all: cards.length };
  const matching = [];
  for (const question of cards) {
    const record = state.records[question.id];
    const seen = Boolean(record?.firstSeen);
    const status = progressStatus(question);
    counts[status] = (counts[status] || 0) + 1;
    if (seen) counts.seen += 1;
    if (selected === "seen" ? !seen : selected !== "all" && selected !== status) continue;
    if (wrongOnly && !hadIncorrectAnswer(record)) continue;
    if (query && !`${question.stem} ${question.concept || ""} ${originText(question)}`.toLowerCase().includes(query))
      continue;
    const reviewedAt = record?.syncReviewedAt || Date.parse(record?.lastReviewed || record?.firstSeen) || 0;
    const attempts = Number(record?.recallAttempts) || 0;
    const accuracy = attempts ? Number(record.recallCorrect || 0) / attempts : Infinity;
    const nextReview = status === "due" ? state.day : record?.parked ? "" : record?.due;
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
  const comparator = historyComparators[state.historySort];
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
      ? `${originText(question)} · ${historyResultLabel(record)}`
      : originText(question);
    const attempts = document.createElement("span");
    attempts.className = "history-meta history-attempts";
    attempts.textContent = `${count} ${count === 1 ? "attempt" : "attempts"}`;
    if (state.historySort === "accuracy" && count) {
      attempts.textContent = `${record.recallCorrect || 0}/${count} correct`;
    } else if (state.historySort === "due" && nextReview !== "9999-12-31") {
      attempts.textContent = shortDayFormatter.format(calendarDate(nextReview));
      attempts.title = "Next review";
    } else if (state.historySort === "lecture" && question.lecture > 0) {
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

function renderHistory(focus) {
  const question =
    historyQuestionId && scopedQuestions().find(item => item.id === historyQuestionId && !isUnseen(item));
  renderRail();
  updateStudyProgress();
  elements["empty-view"].hidden = true;
  elements["question-view"].hidden = !question;
  elements["history-actions"].hidden = !question;
  elements["history-view"].hidden = Boolean(question);
  if (question) {
    const record = state.records[question.id];
    const queued = reviewRequested(record) && !record.parked;
    const button = elements["queue-history-question"];
    button.disabled = queued;
    button.textContent = queued ? "Queued for review" : "Queue for review";
    const title = historyResultLabel(record);
    const schedule =
      !record.parked && record.due
        ? isDue(question)
          ? "Due now."
          : `Next review on ${dayFormatter.format(calendarDate(record.due))}.`
        : "";
    renderQuestion(question, { history: true, selected: null, feedback: { title, schedule } }, { retry: false });
  } else {
    historyQuestionId = null;
    renderSlidePreview(false);
    renderProgressStats(scopedQuestions());
    renderHistoryList();
  }
  if (focus) elements[question ? "question-title" : "history-title"].focus();
}

function parkedSelection() {
  const terms = elements["parked-search"].value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const origin = elements["parked-origin"].value;
  const rows = [];
  let total = 0;
  for (const question of questions) {
    const record = state.records[question.id];
    if (!record?.parked) continue;
    total += 1;
    if (origin !== "all" && origin !== question.kind) continue;
    const lecture = question.lecture > 0 ? `Lecture ${question.lecture}` : "Historical material";
    const format = isFreeResponse(question) ? "Written response" : "Multiple choice";
    const source = originText(question);
    const text =
      `${question.stem} ${question.concept || ""} ${source} ${lecture} ${lectureDisplayName(question.lecture)} ${format}`.toLowerCase();
    if (!terms.every(term => text.includes(term))) continue;
    const parkedAt = record.syncParkedAt || record.syncReviewedAt || Date.parse(record.firstSeen) || 0;
    rows.push({ question, source, lecture, format, parkedAt, attempts: Number(record.recallAttempts) || 0 });
  }
  const compare = parkedComparators[state.parkedSort];
  rows.sort((left, right) => compare(left, right) || mostRecentlyParked(left, right));
  return { rows, total };
}

function parkedRowFor(id) {
  return id && elements["parked-list"].querySelector(`[data-parked-question="${CSS.escape(id)}"]`);
}

function renderParkedList() {
  const { rows, total } = parkedSelection();
  const focusedQuestion = document.activeElement?.dataset.parkedQuestion;
  elements["parked-sort"].value = state.parkedSort;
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

function closeParkedQuestion(focusId) {
  delete state.sessions.parked;
  render(focusId ? undefined : "parked-title");
  if (focusId) (parkedRowFor(focusId) || elements["parked-title"]).focus();
}

function parkedQuestionWasUnparked() {
  if (state.mode !== "parked") return false;
  const session = state.sessions.parked;
  const id = session?.items[session.index]?.id;
  return Boolean(id && !state.records[id]?.parked);
}

function render(focus) {
  if (!state || resumePending) return;
  changeDay();
  if (tour.open) {
    // Preview the real views without moving the learner's saved queue or selected tab.
    const savedState = state;
    const savedHistoryQuestion = historyQuestionId;
    state = {
      ...savedState,
      mode: tourSections[tourStep].dataset.tourMode,
      sessions: {},
      drafts: { ...savedState.drafts }
    };
    historyQuestionId = null;
    try {
      renderStudyView();
    } finally {
      state = savedState;
      historyQuestionId = savedHistoryQuestion;
    }
  } else {
    renderStudyView(focus);
  }
  store.save();
}

function renderStudyView(focus) {
  const parkedMode = state.mode === "parked";
  elements["settings-view"].hidden = state.mode !== "settings";
  elements["parked-view"].hidden = !parkedMode || Boolean(state.sessions.parked);
  elements["parked-actions"].hidden = true;
  if (state.mode === "settings") {
    elements["question-view"].hidden = true;
    elements["history-view"].hidden = true;
    elements["empty-view"].hidden = true;
    elements["history-actions"].hidden = true;
    renderSlidePreview(false);
    renderRail();
    updateStudyProgress();
    elements["sample-settings"].hidden = !scenarioVariants.size;
    const { sampling, examSamples } = store.sampling();
    elements["sample-exam-questions"].disabled = !sampling.enabled;
    elements["sample-questions"].checked = sampling.enabled;
    elements["sample-exam-questions"].checked = examSamples.enabled;
    if (!reviewFormDirty) {
      const { mode, days, retry } = state.reviewSettings;
      elements["review-mode"].value = mode;
      elements["review-days"].value = days;
      elements["same-session-retries"].checked = retry;
      updateReviewIntervalPreview();
    }
    if (focus) elements["settings-title"].focus();
    return;
  }
  if (state.mode === "history") {
    renderHistory(focus);
    return;
  }
  elements["history-view"].hidden = true;
  elements["history-actions"].hidden = true;
  let session = parkedMode && !state.sessions.parked ? null : sessionForCurrentMode();
  if (session?.feedback?.sample > 1) {
    const answered = questionById.get(session.items[session.index]?.id);
    if (!scenarioVariants.has(answered?.id) || !samplingEnabledFor(answered)) nextQuestion(session);
  }
  if (session) skipUnavailable(session);
  if (!parkedMode && session.items.length && session.index >= session.items.length) {
    session = sessionForCurrentMode();
  }
  const entry = session?.items[session.index];
  const question = entry && questionById.get(entry.id);
  renderRail();
  updateStudyProgress();
  elements["question-view"].hidden = !question;
  elements["empty-view"].hidden = Boolean(question) || parkedMode;
  if (question) {
    elements["parked-actions"].hidden = !parkedMode;
    renderQuestion(question, session, entry);
  } else {
    clearFeedback();
    renderSlidePreview(false);
    if (parkedMode) {
      delete state.sessions.parked;
      elements["parked-view"].hidden = false;
      renderParkedList();
    } else {
      renderEmpty();
    }
  }
  if (focus) elements[question ? focus : parkedMode ? "parked-title" : "empty-title"].focus();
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
  if (!state) return;
  store.reconcile();
  state.mode = "settings";
  render();
  const panel = elements["progress-tools"];
  panel.open = true;
  panel.querySelector("summary").focus();
}

function applyStudyShortcuts() {
  const enabled = preferences.get("shortcuts");
  elements["settings-shortcuts"].checked = enabled;
  const helpKey = elements["unknown-key"].textContent;
  for (const [id, key, title] of [
    ["unknown-choice", helpKey],
    ["assisted-reveal", helpKey],
    ["expand-slide", "F", "Expand slide (F)"],
    ["tour-expand-slide", "F", "Expand slide (F)"],
    ["review-again", "R", "Press R to review again"],
    ["next-question", "Enter Space", "Enter or Space"]
  ]) {
    const button = elements[id];
    if (enabled && (id !== "assisted-reveal" || !elements["assisted-reveal-key"].hidden)) {
      button.setAttribute("aria-keyshortcuts", key);
      if (title) button.title = title;
    } else {
      button.removeAttribute("aria-keyshortcuts");
      button.removeAttribute("title");
    }
  }
  for (const button of elements.choices.querySelectorAll("button[data-answer]")) {
    if (enabled && Number(button.dataset.position) <= 5)
      button.setAttribute("aria-keyshortcuts", button.dataset.position);
    else button.removeAttribute("aria-keyshortcuts");
  }
}

function downloadJSON(name, payload) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2) + "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parkCurrentQuestion() {
  if (refreshBeforeAction()) return;
  const session = currentSession();
  const entry = session.items[session.index];
  if (!entry) return;
  const record = (state.records[entry.id] ||= {});
  record.parked = state.mode !== "parked";
  record.syncParkedAt = nextStamp(systemClock.now(), record.syncParkedAt || 0);
  elements.announcement.textContent = record.parked ? "Question parked." : "Question unparked.";
  if (record.parked) {
    nextQuestion(session);
    render("question-title");
  } else {
    const nextId = session.items.slice(session.index + 1).find(item => state.records[item.id]?.parked)?.id;
    closeParkedQuestion(nextId);
  }
  sync.queue();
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
elements["slide-preview-image"].addEventListener("error", event => {
  if (!event.currentTarget.hasAttribute("src")) return;
  event.currentTarget.hidden = true;
  elements["expand-slide"].hidden = true;
  elements["slide-preview-unavailable"].hidden = false;
});
elements["expand-slide"].addEventListener("click", () => {
  if (elements["expand-slide"].hidden) return;
  const image = elements["slide-preview-image"];
  const href = elements["slide-preview-link"].getAttribute("href");
  openSlideViewer(
    href,
    elements["slide-preview-label"].textContent,
    slidePreviewAsset(href),
    image.naturalWidth / image.naturalHeight
  );
});
elements["slide-viewer-image"].addEventListener("load", event => {
  const image = event.currentTarget;
  if (image.naturalHeight) slideViewer.style.setProperty("--slide-ratio", image.naturalWidth / image.naturalHeight);
});
elements["slide-viewer-image"].addEventListener("error", event => {
  event.currentTarget.hidden = true;
  elements["slide-viewer-error"].hidden = false;
});
elements["close-slide-viewer"].addEventListener("click", () => slideViewer.close());
let pressOnSlideBackdrop = false;
slideViewer.addEventListener("pointerdown", event => {
  pressOnSlideBackdrop = event.target === slideViewer;
});
slideViewer.addEventListener("click", event => {
  if (pressOnSlideBackdrop && event.target === slideViewer) slideViewer.close();
});
elements["question-form"].addEventListener("submit", event => event.preventDefault());
elements.choices.addEventListener("click", event => {
  const choice = event.target.closest("button[data-answer]");
  if (choice) submitAnswer(Number(choice.dataset.answer));
});
elements["unknown-choice"].addEventListener("click", () => {
  if (refreshBeforeAction()) return;
  const session = currentSession();
  const entry = session.items[session.index];
  if (!entry || session.feedback) return;
  if (!referencedSlide()) {
    submitAnswer(null);
    return;
  }
  state.pendingPeeks[entry.id] = true;
  session.openPeekId = entry.id;
  render("hide-slide");
});
elements["hide-slide"].addEventListener("click", () => {
  if (refreshBeforeAction()) return;
  currentSession().openPeekId = null;
  render("unknown-choice");
});
elements["assisted-reveal"].addEventListener("click", () => submitAnswer(null));
elements["recall-response"].addEventListener("input", event => {
  const session = currentSession();
  const entry = session.items[session.index];
  const question = entry && questionById.get(entry.id);
  session.response = event.target.value;
  if (question) {
    state.drafts ||= {};
    state.drafts[question.id] = {
      text: event.target.value,
      cleared: false,
      updatedAt: systemClock.preciseNow(),
      writer: draftWriterId,
      signature: bankIdentity({ id: question.id, question })
    };
  }
  store.save();
});
selfRatingButtons.forEach(button =>
  button.addEventListener("click", () => finishSelfAssessment(button.dataset.selfRating))
);
elements["reveal-response"].addEventListener("click", revealExpectedResponse);
function continueAfterFeedback() {
  if (state?.mode === "history") return;
  if (refreshBeforeAction()) return;
  const session = currentSession();
  if (!session.feedback || session.feedback.awaitingSelfRating) return;
  nextQuestion(session);
  render("question-title");
}
elements["next-question"].addEventListener("click", continueAfterFeedback);
elements["review-again"].addEventListener("click", reviewCorrectAnswerAgain);
document.addEventListener("keydown", event => {
  if (
    !preferences.get("shortcuts") ||
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  if (slideViewer.open && event.key.toLowerCase() === "f") {
    event.preventDefault();
    slideViewer.close();
    return;
  }
  const target = event.target;
  const view = elements["question-view"];
  if (
    !(target instanceof Element) ||
    view.hidden ||
    state?.mode === "history" ||
    target.closest("input, textarea, select, [contenteditable]") ||
    document.querySelector("dialog[open]")
  )
    return;

  let action;
  if (event.key === "Enter" || event.key === " ") {
    const next = elements["next-question"];
    if (target !== next && target.closest("button, a[href], summary")) return;
    action = next;
  } else if (/^[1-6]$/.test(event.key) && elements.feedback.hidden) {
    action = !elements.choices.hidden && elements.choices.querySelector(`button[data-position="${event.key}"]`);
    if (!action && event.key === elements["unknown-key"].textContent) {
      action = [elements["unknown-choice"], elements["assisted-reveal"], elements["reveal-response"]].find(
        button => !button.hidden
      );
    }
  } else if (event.key === "r") {
    action = elements["review-again"];
  } else if (event.key.toLowerCase() === "f") {
    action = elements["expand-slide"];
  }

  if (action && !action.hidden) {
    event.preventDefault();
    action.click();
  }
});
let reviewTouch = null;
elements.feedback.addEventListener(
  "touchstart",
  event => {
    const touch = event.touches.length === 1 && event.touches[0];
    reviewTouch = touch && !elements["next-question"].hidden ? { x: touch.clientX, y: touch.clientY } : null;
  },
  { passive: true }
);
elements.feedback.addEventListener("touchcancel", () => {
  reviewTouch = null;
});
elements.feedback.addEventListener("touchend", event => {
  const start = reviewTouch;
  reviewTouch = null;
  if (!start || event.touches.length || event.changedTouches.length !== 1) return;
  const touch = event.changedTouches[0];
  const distance = start.x - touch.clientX;
  if (distance >= 72 && distance > 1.5 * Math.abs(start.y - touch.clientY)) continueAfterFeedback();
});
elements["park-question"].addEventListener("click", parkCurrentQuestion);
elements["parked-search"].addEventListener("input", renderParkedList);
elements["parked-origin"].addEventListener("change", renderParkedList);
elements["parked-sort"].addEventListener("change", event => {
  state.parkedSort = event.currentTarget.value;
  renderParkedList();
  store.save();
});
elements["parked-list"].addEventListener("click", event => {
  const button = event.target.closest("button[data-parked-question]");
  if (!button || refreshBeforeAction() || state.mode !== "parked") return;
  const { rows } = parkedSelection();
  const index = rows.findIndex(({ question }) => question.id === button.dataset.parkedQuestion);
  if (index < 0) {
    renderParkedList();
    return;
  }
  const items = rows.slice(index).map(({ question }) => ({ id: question.id, retry: false }));
  state.sessions.parked = { retryDelay, items, index: 0, selected: null, feedback: null };
  render("question-title");
});
elements["parked-back"].addEventListener("click", () => {
  const session = state.sessions.parked;
  closeParkedQuestion(session?.items[session.index]?.id);
});
elements["history-search"].addEventListener("input", renderHistoryList);
elements["history-status"].addEventListener("change", renderHistoryList);
elements["history-wrong"].addEventListener("change", renderHistoryList);
elements["history-sort"].addEventListener("change", event => {
  state.historySort = event.currentTarget.value;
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
  preferences.set("chartView", button.dataset.chartView);
  renderRecallTrend(scopedQuestions());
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
  render("question-title");
});
elements["history-back"].addEventListener("click", () => {
  historyQuestionId = null;
  render("history-title");
});
elements["queue-history-question"].addEventListener("click", () => {
  if (refreshBeforeAction() || state.mode !== "history") return;
  const record = state.records[historyQuestionId];
  if (!record?.firstSeen || (reviewRequested(record) && !record.parked)) return;
  record.reviewRequestedAt = nextStamp(systemClock.now(), record.syncReviewedAt || 0);
  if (record.parked) {
    record.parked = false;
    record.syncParkedAt = nextStamp(systemClock.now(), record.syncParkedAt || 0);
  }
  elements.announcement.textContent = "Question added to Study.";
  render();
  sync.queue();
});
modeButtons.forEach(button =>
  button.addEventListener("click", () => {
    store.reconcile();
    if (!state || store.isStale()) return;
    if (state.mode !== button.dataset.mode) historyQuestionId = null;
    if (state.mode === "settings" && button.dataset.mode !== "settings") {
      reviewFormDirty = false;
      elements["review-settings-status"].textContent = "";
    }
    state.mode = button.dataset.mode;
    if (state.mode === "parked") closeParkedQuestion();
    else render(state.mode === "settings" ? "settings-title" : undefined);
  })
);
elements["lecture-filter"].addEventListener("change", event => {
  if (refreshBeforeAction()) return;
  state.lecture = event.target.value;
  render();
});
elements["origin-filter"].addEventListener("change", event => {
  if (refreshBeforeAction()) return;
  state.origin = event.target.value;
  render();
});
elements["paper-filter"].addEventListener("change", event => {
  if (refreshBeforeAction()) return;
  state.paper = event.target.value;
  render();
});
elements["question-order"].addEventListener("change", event => {
  const order = event.target.value;
  store.reconcile();
  if (!state || store.isStale()) return;
  state.questionOrder = order;
  render();
});
elements["review-mode"].addEventListener("change", event => {
  const mode = event.target.value;
  elements["review-days"].value =
    state.reviewSettings.mode === mode
      ? state.reviewSettings.days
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
  if (!state || !event.currentTarget.reportValidity()) return;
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
  render();
  sync.queue();
});
for (const [id, key] of [
  ["sample-questions", "sampling"],
  ["sample-exam-questions", "examSamples"]
]) {
  elements[id].addEventListener("change", event => {
    if (store.setSampling(key, event.target.checked) !== "saved") return;
    render();
    sync.queue();
  });
}
elements["empty-action"].addEventListener("click", () => {
  if (refreshBeforeAction()) return;
  if (state.mode === "practice" && !elements["empty-view"].hidden) {
    const early = tomorrowReviews();
    if (!early.length) return;
    const now = systemClock.now();
    for (const question of early) {
      const record = state.records[question.id];
      record.reviewRequestedAt = nextStamp(now, record.syncReviewedAt || 0);
    }
    elements.announcement.textContent =
      early.length === 1 ? "Tomorrow’s review is ready." : `${early.length} reviews moved to today’s queue.`;
    render("question-title");
    sync.queue();
  }
});
elements["download-bank"].addEventListener("click", () => {
  if (!state) return;
  store.reconcile();
  downloadJSON("questions.json", activeBank);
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
    state.mode = "settings";
    if (!loader.saveCustomBank(candidate.value))
      elements["bank-status"].textContent +=
        " This browser could not persist the imported bank; it remains available in this tab.";
    render();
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
  openSlideViewer(href, title, slidePreviewAsset(href));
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
  if (!device.key() || !state) return;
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
  if (!device.key() || !state) return;
  if (!device.replace()) {
    elements["reset-status"].textContent = "Your browser is blocking storage. Allow site storage and try again.";
    elements["reset-status"].hidden = false;
    return;
  }
  window.location.reload();
});
elements["export-progress"].addEventListener("click", () => {
  if (!state) return;
  downloadJSON("study-progress.json", store.exportProgress());
  elements["progress-status"].textContent = "Progress file downloaded.";
});
elements["import-progress"].addEventListener("click", () => elements["progress-file"].click());
elements["progress-file"].addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file || !state) return;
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
    if (result.changed) render();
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
function refreshProgressDisplay() {
  if (!state || resumePending) return;
  const inQuestion = ["practice", "parked"].includes(state.mode) && !elements["question-view"].hidden;
  if (!tour.open && parkedQuestionWasUnparked()) {
    closeParkedQuestion();
  } else if (inQuestion && !tour.open && !store.isStale()) {
    // Keep the displayed question and its controls mounted while shared progress arrives.
    changeDay();
    updateStudyProgress();
    updateParkedCount();
    const session = state.sessions[currentKey()];
    const question = questionById.get(session?.items[session.index]?.id);
    if (question) renderCardStats(question, session);
    store.save();
  } else {
    render();
  }
}

function refreshStudyView() {
  const outcome = store.reconcile();
  if (outcome === "reconfigured") render();
  else if (outcome !== "same" || (state && state.day !== localDay())) refreshProgressDisplay();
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
    if (outcome === "reconfigured") render();
    else if (outcome !== "same") refreshProgressDisplay();
  }
});

/** Another tab imported a bank (`text`) or went back to the default one (null). */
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
  render();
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
  if (invalidResumeLink) state.mode = "settings";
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
  render();
  elements["copy-resume"].hidden = !device.key();
  if (initial.bank.questions.length && !tourWasOpened && !preferences.get("tourSeen")) openQuickTour();
}
setSidebarCollapsed(preferences.get("sidebarCollapsed"));
setQuestionSourcesOpen(preferences.get("sourcesOpen"));
applySlidePreviewPreference();
applyStudyShortcuts();
resumePending = connectProgress();
initializeBank();
