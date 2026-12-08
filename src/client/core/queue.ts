import { studyScopeGroups, type BankIndex, type StudyScopeGroup } from "./bank.ts";
import { initialSampleNumber, sampleQuestion, shuffle, shuffleOptionOrder } from "./card.ts";
import { eligible, isDue, isUnseen, readyForStudy, reviewRequested } from "./scheduling.ts";
import type {
  DeepReadonly,
  Question,
  QuestionOrder,
  Random,
  SamplingPreferences,
  Session,
  SessionItem,
  StudyState,
  TabView
} from "./types.ts";

export const retryDelay = 15;
export const minimumRetryDelay = 10;

interface ScopeFilters {
  readonly lectures: readonly string[];
  readonly origins: readonly string[];
  readonly papers: readonly string[];
}
type ModeScope = ScopeFilters & Pick<TabView, "mode">;

export interface OrderOptions {
  readonly questionOrder: QuestionOrder;
  readonly random: Random;
  readonly sampling?: SamplingPreferences;
}

export interface SessionItemOptions {
  readonly retry: boolean;
  readonly study: Pick<StudyState, "mode" | "records">;
  readonly bank: Pick<BankIndex, "variants">;
  readonly random: Random;
  readonly sampling?: SamplingPreferences;
}

export function createSessionItem(question: Question, options: SessionItemOptions): SessionItem {
  const sampleNumber = options.sampling
    ? initialSampleNumber(question, {
        mode: options.study.mode,
        record: options.study.records[question.id],
        variants: options.bank.variants,
        sampling: options.sampling
      })
    : 0;
  const displayed = sampleQuestion(question, options.bank.variants, sampleNumber);
  const optionOrder = shuffleOptionOrder(displayed.options, options.random);
  return {
    id: question.id,
    retry: options.retry,
    optionOrder,
    ...(sampleNumber > 0 && { sampleNumber })
  };
}

const matchesSelection = (selected: readonly string[], value: string | undefined): boolean =>
  selected.length === 0 || (value !== undefined && selected.includes(value));

export function scopedQuestions(questions: readonly Question[], filters: ScopeFilters): Question[] {
  return questions.filter(
    question =>
      matchesSelection(filters.lectures, String(question.lecture)) &&
      matchesSelection(filters.origins, question.kind) &&
      matchesSelection(filters.papers, question.paper)
  );
}

const selectionKey = (selected: readonly string[]): string => (selected.length ? selected.join("+") : "all");

// Default scopes keep the plain key so saved sessions survive; each other scope gets its own session.
const scopeKeys: Readonly<Record<StudyScopeGroup, { readonly included: boolean; readonly suffix: string }>> = {
  optionalPapers: { included: false, suffix: "optional-papers" },
  historical: { included: false, suffix: "historical" },
  lectureQuestions: { included: true, suffix: "without-lecture-questions" }
};

export function currentKey(view: ModeScope, bank?: Pick<BankIndex, "studyScope">): string {
  if (view.mode === "parked") return "parked";
  const key = `${view.mode}/${selectionKey(view.lectures)}/${selectionKey(view.origins)}/${selectionKey(view.papers)}`;
  const scope = bank?.studyScope ?? {};
  const suffixes = studyScopeGroups.flatMap(group => {
    const included = scope[group];
    return included === undefined || included === scopeKeys[group].included ? [] : [scopeKeys[group].suffix];
  });
  return [key, ...suffixes].join("/");
}

export function diversify(items: readonly Question[]): Question[] {
  const buckets = new Map<string, Question[]>();
  for (const item of items) {
    const key = `${String(item.lecture)}/${item.kind}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }
  const ordered: Question[] = [];
  while (buckets.size) {
    for (const [key, bucket] of buckets) {
      const next = bucket.shift();
      if (next) ordered.push(next);
      if (!bucket.length) buckets.delete(key);
    }
  }
  return ordered;
}

export function lecturePage(question: Question): number {
  const { lecture } = question;
  const explanationLecture = question.slideLecture ?? lecture;
  const promptLecture = question.slideSourceLecture ?? explanationLecture;
  if (promptLecture === lecture && question.slideSourcePage) return question.slideSourcePage;
  if (explanationLecture === lecture && question.page) return question.page;
  const additionalPages = (question.additionalSlideSources ?? [])
    .filter(source => source.lecture === lecture)
    .map(source => source.page);
  return additionalPages.length ? Math.min(...additionalPages) : Number.MAX_SAFE_INTEGER;
}

export function compareLectures(a: Pick<Question, "lecture">, b: Pick<Question, "lecture">): number {
  const lectureA = a.lecture > 0 ? a.lecture : Number.MAX_SAFE_INTEGER;
  const lectureB = b.lecture > 0 ? b.lecture : Number.MAX_SAFE_INTEGER;
  return lectureA - lectureB;
}

export function orderNewQuestions(unseen: readonly Question[], order: QuestionOrder, random: Random): Question[] {
  switch (order) {
    case "slide":
      return [...unseen].sort((a, b) => compareLectures(a, b) || lecturePage(a) - lecturePage(b));
    case "shuffle":
      return shuffle(unseen, random).sort(compareLectures);
    case "random":
      return shuffle(unseen, random);
  }
}

export function availableInSession(
  item: DeepReadonly<SessionItem>,
  study: DeepReadonly<Pick<StudyState, "mode" | "day" | "records">>,
  bank: Pick<BankIndex, "byId">,
  reviewsPaused = false
): boolean {
  const question = bank.byId.get(item.id);
  if (!question) return false;
  const record = study.records[question.id];
  return study.mode === "parked" || item.retry
    ? eligible(record, study.mode)
    : readyForStudy(record, study.day, reviewsPaused);
}

function reorderableUnseen(item: SessionItem | undefined, study: StudyState, bank: BankIndex): Question | null {
  if (!item || item.retry) return null;
  const question = bank.byId.get(item.id);
  const record = question ? study.records[question.id] : undefined;
  return question && isUnseen(record) && eligible(record, "practice") ? question : null;
}

export function updateSavedStudyOrder(
  session: Session,
  study: StudyState,
  bank: BankIndex,
  options: OrderOptions
): void {
  if (session.questionOrder === options.questionOrder) return;
  const positions: number[] = [];
  const unseen: Question[] = [];
  const existingById = new Map<string, SessionItem>();
  const start = session.index + (session.feedback ? 1 : 0);
  for (let index = start; index < session.items.length; index += 1) {
    const entry = session.items[index];
    const question = reorderableUnseen(entry, study, bank);
    if (entry && question) {
      positions.push(index);
      unseen.push(question);
      existingById.set(question.id, entry);
    }
  }
  const ordered = orderNewQuestions(unseen, options.questionOrder, options.random);
  positions.forEach((position, offset) => {
    const question = ordered[offset];
    if (!question) return;
    const saved = existingById.get(question.id);
    session.items[position] = saved?.optionOrder
      ? saved
      : createSessionItem(question, {
          retry: false,
          study,
          bank,
          random: options.random,
          ...(options.sampling !== undefined && { sampling: options.sampling })
        });
  });
  session.questionOrder = options.questionOrder;
}

export function prioritizeRequestedReviews(
  session: Session,
  study: StudyState,
  bank: BankIndex,
  options?: Pick<OrderOptions, "random" | "sampling">
): void {
  const current = session.items[session.index];
  const inProgress = Boolean(!session.feedback && current?.optionOrder && availableInSession(current, study, bank));
  const requested = scopedQuestions(bank.questions, study)
    .filter(
      question =>
        eligible(study.records[question.id], "practice") &&
        reviewRequested(study.records[question.id]) &&
        !(inProgress && question.id === current?.id)
    )
    .sort((a, b) => (study.records[a.id]?.reviewRequestedAt ?? 0) - (study.records[b.id]?.reviewRequestedAt ?? 0));
  if (!requested.length) return;
  const ids = new Set(requested.map(question => question.id));
  const pending = session.index + Number(Boolean(session.feedback || inProgress));
  const pendingById = new Map(session.items.slice(pending).map(item => [item.id, item]));
  const items = requested.map(question => {
    const existing = pendingById.get(question.id);
    if (existing) return existing;
    return options
      ? createSessionItem(question, {
          retry: false,
          study,
          bank,
          random: options.random,
          ...(options.sampling !== undefined && { sampling: options.sampling })
        })
      : { id: question.id, retry: false };
  });
  const remaining = session.items.slice(pending).filter(item => !ids.has(item.id));
  session.items = [...session.items.slice(0, pending), ...items, ...remaining];
}

function interleavePracticeItems<T>(due: readonly T[], unseen: readonly T[]): T[] {
  const ordered: T[] = [];
  for (let index = 0; index < Math.max(due.length, unseen.length); index += 1) {
    const dueCard = due[index];
    const unseenCard = unseen[index];
    if (dueCard !== undefined) ordered.push(dueCard);
    if (unseenCard !== undefined) ordered.push(unseenCard);
  }
  return ordered;
}

export function restoreMixedPracticeOrder(session: Session, study: StudyState, bank: BankIndex): void {
  const start = session.index + Number(Boolean(session.feedback || session.openPeekId || session.response));
  const positions: number[] = [];
  const due: SessionItem[] = [];
  const unseen: SessionItem[] = [];
  for (let index = start; index < session.items.length; index += 1) {
    const item = session.items[index];
    if (!item || item.retry || !availableInSession(item, study, bank)) continue;
    positions.push(index);
    const group = isDue(study.records[item.id], study.day) ? due : unseen;
    group.push(item);
  }
  interleavePracticeItems(due, unseen).forEach((item, index) => {
    const position = positions[index];
    if (position !== undefined) session.items[position] = item;
  });
}

export function startPracticeSession(study: StudyState, bank: BankIndex, options: OrderOptions): Session {
  const available = scopedQuestions(bank.questions, study).filter(q => readyForStudy(study.records[q.id], study.day));
  const requested = available
    .filter(q => reviewRequested(study.records[q.id]))
    .sort((a, b) => (study.records[a.id]?.reviewRequestedAt ?? 0) - (study.records[b.id]?.reviewRequestedAt ?? 0));
  const requestedIds = new Set(requested.map(q => q.id));
  const rest = available.filter(q => !requestedIds.has(q.id));
  const due = diversify(rest.filter(q => isDue(study.records[q.id], study.day)));
  const unseen = orderNewQuestions(
    rest.filter(q => !isDue(study.records[q.id], study.day)),
    options.questionOrder,
    options.random
  );
  const dueDate = (question: Question) => study.records[question.id]?.due || study.day;
  due.sort((a, b) => dueDate(a).localeCompare(dueDate(b)));
  const ordered = [...requested, ...interleavePracticeItems(due, unseen)];
  const items = ordered.map(question =>
    createSessionItem(question, {
      retry: false,
      study,
      bank,
      random: options.random,
      ...(options.sampling !== undefined && { sampling: options.sampling })
    })
  );
  const session: Session = { questionOrder: options.questionOrder, items, index: 0, selected: null, feedback: null };
  study.sessions[currentKey(study, bank)] = session;
  return session;
}
