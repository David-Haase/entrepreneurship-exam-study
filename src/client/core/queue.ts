import type { BankIndex } from "./bank.ts";
import { eligible, isDue, isUnseen, readyForStudy, reviewRequested } from "./scheduling.ts";
import type {
  DeepReadonly,
  Question,
  QuestionOrder,
  Random,
  Session,
  SessionItem,
  StudyState,
  TabView
} from "./types.ts";

export const retryDelay = 15;
export const minimumRetryDelay = 10;

type ScopeFilters = Pick<TabView, "lecture" | "origin" | "paper">;
type ModeScope = Pick<TabView, "mode" | "lecture" | "origin" | "paper">;

export function scopedQuestions(questions: readonly Question[], filters: ScopeFilters): Question[] {
  return questions.filter(question => {
    if (filters.lecture !== "all" && filters.lecture !== String(question.lecture)) return false;
    if (filters.origin !== "all" && filters.origin !== question.kind) return false;
    if (filters.paper !== "all" && question.paper !== filters.paper) return false;
    return true;
  });
}

export function currentKey(view: ModeScope): string {
  return view.mode === "parked" ? "parked" : `${view.mode}/${view.lecture}/${view.origin}/${view.paper}`;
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
  const ordered = [...unseen];
  if (order !== "shuffle") {
    return ordered.sort((a, b) => compareLectures(a, b) || lecturePage(a) - lecturePage(b));
  }
  for (let index = ordered.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const current = ordered[index];
    const picked = ordered[other];
    if (current && picked) {
      ordered[index] = picked;
      ordered[other] = current;
    }
  }
  return ordered.sort(compareLectures);
}

export function availableInSession(
  item: DeepReadonly<SessionItem>,
  study: DeepReadonly<Pick<StudyState, "mode" | "day" | "records">>,
  bank: Pick<BankIndex, "byId">
): boolean {
  const question = bank.byId.get(item.id);
  if (!question) return false;
  const record = study.records[question.id];
  return study.mode === "parked" || item.retry ? eligible(record, study.mode) : readyForStudy(record, study.day);
}

function reorderableUnseen(item: SessionItem | undefined, study: StudyState, bank: BankIndex): Question | null {
  if (!item || item.retry) return null;
  const question = bank.byId.get(item.id);
  const record = question ? study.records[question.id] : undefined;
  return question && isUnseen(record) && eligible(record, "practice") ? question : null;
}

export function updateSavedStudyOrder(session: Session, study: StudyState, bank: BankIndex, random: Random): void {
  if (session.questionOrder === study.questionOrder) return;
  const positions: number[] = [];
  const unseen: Question[] = [];
  const start = session.index + (session.feedback ? 1 : 0);
  for (let index = start; index < session.items.length; index += 1) {
    const question = reorderableUnseen(session.items[index], study, bank);
    if (question) {
      positions.push(index);
      unseen.push(question);
    }
  }
  const ordered = orderNewQuestions(unseen, study.questionOrder, random);
  positions.forEach((position, offset) => {
    const question = ordered[offset];
    if (question) session.items[position] = { id: question.id, retry: false };
  });
  session.questionOrder = study.questionOrder;
}

export function prioritizeRequestedReviews(session: Session, study: StudyState, bank: BankIndex): void {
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
  const next = session.items[pending];
  const items = requested.map(question => (next?.id === question.id ? next : { id: question.id, retry: false }));
  const remaining = session.items.slice(pending).filter(item => !ids.has(item.id));
  session.items = [...session.items.slice(0, pending), ...items, ...remaining];
}

export function startPracticeSession(study: StudyState, bank: BankIndex, random: Random): Session {
  const available = scopedQuestions(bank.questions, study).filter(q => readyForStudy(study.records[q.id], study.day));
  const due = diversify(available.filter(q => isDue(study.records[q.id], study.day)));
  const unseen = orderNewQuestions(
    available.filter(q => !isDue(study.records[q.id], study.day)),
    study.questionOrder,
    random
  );
  const dueDate = (question: Question) => study.records[question.id]?.due || study.day;
  due.sort((a, b) => dueDate(a).localeCompare(dueDate(b)));
  const items: SessionItem[] = [];
  for (let index = 0; index < Math.max(due.length, unseen.length); index += 1) {
    const dueCard = due[index];
    const unseenCard = unseen[index];
    if (dueCard) items.push({ id: dueCard.id, retry: false });
    if (unseenCard) items.push({ id: unseenCard.id, retry: false });
  }
  const session: Session = { questionOrder: study.questionOrder, items, index: 0, selected: null, feedback: null };
  prioritizeRequestedReviews(session, study, bank);
  study.sessions[currentKey(study)] = session;
  return session;
}
