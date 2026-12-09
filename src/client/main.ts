import "./styles/fonts.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/question.css";
import "./styles/slides.css";
import "./styles/feedback.css";
import "./styles/progress.css";
import "./styles/accessibility.css";
import "./styles/settings.css";
import "./styles/exam.css";
import "./styles/tour.css";
import "./styles/responsive.css";
import { decodeJson } from "../shared/decode.ts";
import type { PreferenceName } from "../shared/preferences.ts";
import { excludedByStudyScope, studyScopeGroupTest, type BankIndex } from "./core/bank.ts";
import { decodeBank } from "./core/bank-schema.ts";
import type { ExamScope } from "./core/exam/selection.ts";
import type { ExamScoring } from "./core/exam/stats.ts";
import type { Bank } from "./core/types.ts";
import { createBankLoader, createStudyBankReader } from "./state/bank-loader.ts";
import { systemClock } from "./state/clock.ts";
import { createDeviceKey } from "./state/device-key.ts";
import { createExamStore } from "./state/exam-store.ts";
import { browserHttp } from "./state/http.ts";
import { createPreferences, isStudyScopePreference, studyScopeChoices } from "./state/preferences.ts";
import { createProgressStore } from "./state/progress-store.ts";
import { createWriterId, cryptoRandom, random } from "./state/random.ts";
import { browserStorage } from "./state/storage.ts";
import { storageKeys } from "./state/storage-keys.ts";
import { createStudyController } from "./state/study-controller.ts";
import { createSyncClient } from "./state/sync.ts";
import { reloadPage, startApp } from "./ui/bootstrap.ts";
import { createDevicesUi } from "./ui/devices.ts";
import { collectDom } from "./ui/dom.ts";
import { createExamScreen } from "./ui/exam/screen.ts";
import { createLayoutUi } from "./ui/layout.ts";
import { createNoticeUi } from "./ui/notice.ts";
import { createParkedScreen } from "./ui/parked.ts";
import { createProgressScreen } from "./ui/progress/screen.ts";
import { createScreenRenderer } from "./ui/screen-renderer.ts";
import { createSettingsScreen } from "./ui/settings.ts";
import { mountStudyEvents } from "./ui/study/events.ts";
import { createPracticeScreen, createStudyCardHost } from "./ui/study/screen.ts";
import { createSlideUi } from "./ui/study/slides.ts";
import { createTourUi } from "./ui/tour.ts";
import course from "virtual:course";

function decodeEmbeddedBank(text: string): Bank {
  const bank = decodeJson(text, decodeBank);
  if (!bank.ok) throw new Error(`The question bank in index.html is invalid: ${bank.error.message}`);
  return bank.value;
}

const dom = collectDom(document);
const embeddedBank = decodeEmbeddedBank(dom.questions.textContent || "");
const pageUrl = () => window.location.href;
const platform = browserStorage();
const keys = storageKeys(course.id, embeddedBank.id);
function applySyncedPreferences(names: readonly PreferenceName[]): void {
  layout.applyPreferences();
  const refresh = names.some(
    name =>
      isStudyScopePreference(name) ||
      name === "questionOrder" ||
      name === "reviewsPaused" ||
      (name === "chartView" && store.study()?.mode === "history")
  );
  if (refresh) controller.refreshStudy();
  else if (names.includes("shortcuts")) exam.refresh();
}

const preferences = createPreferences({
  storage: platform,
  keys,
  clock: systemClock,
  onExternalChange: applySyncedPreferences,
  onLocalChange: () => {
    sync.queue();
  },
  report: error => {
    reportError(error);
  }
});
const device = createDeviceKey(platform, keys, cryptoRandom, (key, previousKey) =>
  preferences.connect(key, previousKey)
);
const loader = createBankLoader({ http: browserHttp, local: platform.local, keys, embedded: embeddedBank, pageUrl });
const writerId = createWriterId(systemClock);
const optionalPapers = course.optionalPapers ?? [];
const showStorageSaved = (saved: boolean) => {
  dom["storage-note"].hidden = saved;
};

const { store, studySession } = createProgressStore({
  storage: platform,
  keys,
  device,
  preferences,
  course: { bankId: embeddedBank.id, examDate: course.examDate },
  clock: systemClock,
  storedCustomBank: () => loader.storedCustomBank(),
  report: error => {
    reportError(error);
  },
  hooks: {
    bankConfigured: (bank, report) => {
      progress.resetOnBankChange();
      settings.resetOnBankChange();
      exam.refresh();
      layout.showConfiguredBank(bank, report);
    },
    staleTab: () => {
      const message = `${course.title} changed in another tab. Reload this page to continue with the current question bank.`;
      dom["bank-status"].textContent = message;
      notice.showReloadRequired(message);
    },
    storageSaved: showStorageSaved,
    corruptStorage: message => {
      console.error(`Stored progress could not be read (${message}); leaving it untouched.`);
      notice.showCorruptStorage();
    },
    corruptStorageCleared: () => {
      notice.clearCorruptStorage();
      exam.refresh();
    }
  }
});

const studyScope = {
  source: { optionalPapers, historicalLectures: course.historicalLectures ?? [] },
  choices: () => studyScopeChoices(preferences)
};
const examScope = (bank: BankIndex): ExamScope => {
  const choices = studyScope.choices();
  return {
    hidden: excludedByStudyScope(bank, studyScope.source, choices, ["historical", "lectureQuestions"]),
    historical: studyScopeGroupTest(bank, studyScope.source, "historical"),
    historicalIncluded: choices.historical
  };
};
const examScoring: ExamScoring = questionId => {
  const bank = store.bank();
  const question = bank?.byId.get(questionId);
  return !bank || !question || !examScope(bank).hidden(question);
};
const studyStore = {
  bank: createStudyBankReader(() => store.bank(), studyScope.source, studyScope.choices),
  study: () => store.study(),
  exams: () => store.exams(),
  sampling: () => store.sampling(),
  reconcile: () => store.reconcile(),
  isStale: () => store.isStale()
};

const sync = createSyncClient({
  http: browserHttp,
  device,
  courseBankId: embeddedBank.id,
  preferences,
  store,
  pageUrl,
  hooks: {
    status: status => {
      devices.renderSyncStatus(status);
    },
    progressMerged: () => {
      controller.refreshProgress();
    }
  }
});

const slides = createSlideUi(dom, questionId => {
  controller.dispatch({ type: "transcript-opened", questionId });
});
const cardHost = createStudyCardHost(dom, slides, course);
const controller = createStudyController({
  store: studyStore,
  studySession,
  sync,
  questionOrder: () => preferences.get("questionOrder"),
  reviewsPaused: () => preferences.get("reviewsPaused"),
  course,
  clock: systemClock,
  random,
  writerId,
  hooks: {
    isSuspended: () => isResumePending(),
    previewMode: () => tour.previewMode(),
    render: (frame, focus) => {
      renderer.render(frame, focus);
    },
    updateProgress: frame => renderer.updateProgress(frame),
    announce: message => {
      dom.announcement.textContent = message;
    },
    focusParkedRow: questionId => {
      parked.focusRow(questionId);
    },
    leaveScreen: mode => {
      renderer.leave(mode);
    }
  }
});

const { refreshStudy, dispatchView } = controller;
const examStore = createExamStore({
  storage: platform,
  store,
  sync,
  course,
  examScope,
  clock: systemClock,
  random,
  newExamId: () => `exam-${cryptoRandom.hex(8)}`,
  report: error => {
    reportError(error);
  },
  storageSaved: showStorageSaved
});
const exam = createExamScreen({
  dom,
  course,
  examScope,
  examScoring,
  store,
  examStore,
  clock: systemClock,
  cardHost,
  dispatchView,
  shortcutsEnabled: () => preferences.get("shortcuts")
});
const notice = createNoticeUi({ dom, store, sync, refreshStudy, reloadPage });
const layout = createLayoutUi({ dom, course, preferences, cardHost, refreshStudy, dispatchView });
const parked = createParkedScreen({ dom, course, store: studyStore, cardHost, dispatchView });
const progress = createProgressScreen({
  dom,
  course,
  store: studyStore,
  preferences,
  cardHost,
  refreshStudy,
  dispatchView,
  examScoring,
  openExamReview: examId => {
    exam.openReview(examId);
  }
});
const settings = createSettingsScreen({ dom, store, loader, sync, preferences, cardHost, reloadPage, refreshStudy });
const devices = createDevicesUi({ dom, device, store, sync, notice, pageUrl, reloadPage, refreshStudy, dispatchView });
const tour = createTourUi({
  dom,
  course,
  store,
  preferences,
  slides,
  random,
  refreshStudy,
  focusTarget: () => {
    const study = store.study();
    return study ? renderer.focusTarget(study.mode) : null;
  }
});
const renderer = createScreenRenderer({
  screens: {
    practice: createPracticeScreen(dom, cardHost),
    exam: exam.screen,
    parked: parked.screen,
    history: progress.screen,
    settings: settings.screen
  },
  shortcuts: () => preferences.get("shortcuts"),
  autoSlidePreview: () => layout.autoSlidePreview(),
  renderChrome: view => {
    layout.renderChrome(view);
  },
  updateTotals: view => {
    layout.updateTotals(view);
  }
});

notice.bindEvents();
layout.bindPreferenceEvents();
slides.bindEvents();
mountStudyEvents({
  dom,
  slides,
  shortcutsEnabled: () => preferences.get("shortcuts"),
  currentCard: () => cardHost.currentCard(),
  dispatch: action => {
    controller.dispatch(action);
  }
});
parked.bindEvents();
progress.bindEvents();
layout.bindNavigationEvents();
settings.bindEvents();
devices.bindEvents();
tour.bindEvents();

const isResumePending = startApp({
  dom,
  keys,
  preferences,
  device,
  loader,
  store,
  sync,
  layout,
  devices,
  notice,
  tour,
  study: controller,
  exam,
  reloadPage
});
