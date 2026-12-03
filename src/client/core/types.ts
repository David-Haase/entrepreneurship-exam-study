// Domain shapes of the question bank and of this tab's study state.

/** A source of numbers in [0, 1); `Math.random` in the app, a seeded function in tests. */
export type Random = () => number;

export type QuestionKind = "original" | "generated" | "lecture";
export type Mode = "practice" | "parked" | "history" | "settings";
export const chartViews = ["today", "week", "activity"] as const;
export type ChartView = (typeof chartViews)[number];
export type QuestionOrder = "slide" | "shuffle";
export type HistorySort = "recent" | "most-attempts" | "fewest-attempts" | "accuracy" | "due" | "lecture";
export type ParkedSort = "recent" | "oldest" | "lecture" | "attempts";
export type ReviewResult = "correct" | "incorrect" | "needs-review" | "self-assessed" | "assisted";
export type ActivityType = "new" | "recall" | "retry";

export interface SlideSource {
  readonly lecture: number;
  readonly page: number;
  readonly title?: string;
}

/** One question as `validateBank` accepts it. */
export interface Question {
  readonly id: string;
  readonly lecture: number;
  readonly kind: QuestionKind;
  readonly stem: string;
  /** Empty for a free-response question. */
  readonly options: readonly string[];
  /** Zero-based index of the correct option; `null` for free-response and ungraded questions. */
  readonly answer: number | null;
  readonly explanation: string;
  readonly concept: string;
  readonly page: number | null;
  readonly slideTitle: string;
  readonly slideLecture?: number;
  readonly slideSourceLecture?: number;
  readonly slideSourcePage?: number | null;
  readonly slideSourceTitle?: string;
  readonly additionalSlideSources?: readonly SlideSource[];
  /** Originals only: the exam paper, the question number and the pages in the paper. */
  readonly paper?: string;
  readonly number?: string | number;
  readonly examPage?: number;
  readonly keyPage?: number | null;
  readonly figure?: string;
  /** SHA-256 of the figure file. */
  readonly figureRevision?: string;
  readonly figureAlt?: string;
  readonly figureCaption?: string;
  readonly contextUrl?: string;
  readonly contextTitle?: string;
  readonly selfAssess?: boolean;
  readonly ungraded?: boolean;
  readonly disputed?: boolean;
  readonly disputeNote?: string;
}

/** An inline copy of a figure, used while the question still names the same file and revision. */
export interface FigureFallback {
  readonly path: string;
  readonly figureRevision: string;
  readonly data: string;
}

export interface Bank {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly title: string;
  readonly questions: readonly Question[];
  readonly examDate?: string;
  readonly lectureNames?: Readonly<Record<string, string>>;
  readonly sourceFiles?: {
    readonly slides?: Readonly<Record<string, string>>;
    readonly papers?: Readonly<Record<string, string>>;
  };
  readonly figureFallbacks?: Readonly<Record<string, FigureFallback>>;
  /** Signature → the earlier signature whose progress it keeps. */
  readonly preservedProgressSignatures?: Readonly<Record<string, string>>;
  /** The content revision the sync request reports as `bankRevision`. */
  readonly revision?: string;
}

/** An alternative wording of a question (`variants_patch.json`), shown as sample 2 or 3. */
export interface ScenarioSample {
  readonly id: "v2" | "v3";
  readonly stem: string;
  readonly explanation: string;
  readonly options: readonly string[];
  readonly answer: number;
}

/** A question's progress; `normalizeProgressRecord` keeps exactly these fields. */
export interface ProgressRecord {
  firstSeen?: string;
  firstSeenDay?: string;
  lastReviewed?: string;
  due?: string;
  stage?: number;
  recallStreak?: number;
  recallAttempts?: number;
  recallCorrect?: number;
  practiceCount?: number;
  syncReviewedAt?: number;
  syncParkedAt?: number;
  reviewRequestedAt?: number;
  lastResult?: ReviewResult;
  parked?: boolean;
  everIncorrect?: true;
  /** Day → [time of the first recall attempt, whether it was correct]. */
  firstRecallByDay?: Record<string, [number, boolean]>;
  /** Day → attempt id → what kind of attempt it was. */
  activityByDay?: Record<string, Record<string, ActivityType>>;
}

export interface ReviewSettings {
  readonly mode: "fixed" | "growing";
  readonly days: number;
  readonly retry: boolean;
  readonly updatedAt: number;
}

export interface SamplingPreference {
  readonly enabled: boolean;
  readonly updatedAt: number;
}

/** Whether cards rotate through their scenario samples; synced, the later change wins. */
export interface SamplingPreferences {
  readonly sampling: SamplingPreference;
  readonly examSamples: SamplingPreference;
}

/** The text typed for a free-response question, kept per question across sessions. */
export interface Draft {
  text: string;
  cleared: boolean;
  updatedAt: number;
  writer: string;
  signature: string;
}

export interface SessionItem {
  id: string;
  retry: boolean;
  /** Display position → option index, fixed the first time the card is shown. */
  optionOrder?: number[];
  sampleNumber?: number;
}

export interface Feedback {
  title: string;
  schedule?: string;
  hard?: boolean;
  assisted?: boolean;
  awaitingSelfRating?: boolean;
  sample?: number;
  sampleTitle?: string;
  sampleSelected?: number | null;
}

export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends ReadonlyMap<infer K, infer V>
    ? ReadonlyMap<DeepReadonly<K>, DeepReadonly<V>>
    : T extends ReadonlySet<infer V>
      ? ReadonlySet<DeepReadonly<V>>
      : T extends object
        ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
        : T;

export type QuestionFormat =
  | { readonly kind: "choice"; readonly options: readonly string[]; readonly answer: number | null }
  | { readonly kind: "free-response"; readonly selfAssess: boolean };

export type FocusTarget =
  | "question-title"
  | "feedback-title"
  | "hide-slide"
  | "unknown-choice"
  | "parked-title"
  | "history-title"
  | "settings-title"
  | "empty-title";

export interface Session {
  items: SessionItem[];
  index: number;
  selected: number | null;
  feedback: Feedback | null;
  questionOrder?: QuestionOrder;
  openPeekId?: string | null;
  response?: string;
}

export type CardContext =
  | {
      readonly kind: "session";
      readonly mode: "practice" | "parked";
      readonly session: DeepReadonly<Session>;
      readonly entry: DeepReadonly<SessionItem>;
    }
  | {
      readonly kind: "history";
      readonly record: DeepReadonly<ProgressRecord>;
      readonly feedback: DeepReadonly<Feedback>;
    };

/** What one tab shows: its mode, filters, queues and drafts. It lives in sessionStorage, so each tab keeps its own. */
export interface TabView {
  /** The local calendar day the sessions belong to. */
  day: string;
  mode: Mode;
  lecture: string;
  origin: "all" | QuestionKind;
  paper: string;
  questionOrder: QuestionOrder;
  historySort: HistorySort;
  parkedSort: ParkedSort;
  /** Keyed by `currentKey()`: `parked`, or `<mode>/<lecture>/<origin>/<paper>`. */
  sessions: Record<string, Session>;
  drafts: Record<string, Draft>;
  pendingPeeks: Record<string, true>;
}

/** This tab's active study state: its view state plus the shared progress of the profile. */
export interface StudyState extends TabView {
  records: Record<string, ProgressRecord>;
  reviewSettings: ReviewSettings;
}
