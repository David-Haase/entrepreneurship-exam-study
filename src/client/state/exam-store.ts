import type { ExamAttempt } from "../../shared/exams.ts";
import type { BankIndex } from "../core/bank.ts";
import { createPastExam, type PastExamConfig } from "../core/exam/past.ts";
import { createExam, type ExamConfig, type ExamDraw, type ExamScope } from "../core/exam/selection.ts";
import { gradeExam, readActiveExam, type ActiveExam, type ExamTransition } from "../core/exam/session.ts";
import type { CourseLabels } from "../core/labels.ts";
import type { Random } from "../core/types.ts";
import type { BrowserStorage, Clock } from "./ports.ts";
import type { ProgressStore } from "./progress-store.ts";
import type { SyncClient } from "./sync.ts";

export interface ExamStoreDeps {
  readonly storage: Pick<BrowserStorage, "local" | "exclusive">;
  readonly store: Pick<
    ProgressStore,
    "bank" | "study" | "sampling" | "exams" | "isStale" | "activeExamKey" | "recordExam"
  >;
  readonly sync: Pick<SyncClient, "queue">;
  readonly course: CourseLabels;
  readonly examScope: (bank: BankIndex) => ExamScope;
  readonly clock: Pick<Clock, "now">;
  readonly random: Random;
  newExamId(): string;
  report(error: unknown): void;
  storageSaved(saved: boolean): void;
}

/** The exam in progress in this browser. Commands take the storage lock and act on the stored exam. */
export interface ExamStore {
  active(): ActiveExam | null;
  /** A saved exam that needs the scenario variants, which failed to load. */
  needsReload(): boolean;
  refresh(): void;
  start(config: ExamConfig): Promise<void>;
  startPast(config: PastExamConfig): Promise<void>;
  update(transition: ExamTransition): Promise<void>;
  discard(): Promise<void>;
  /** Grades the exam the caller showed; another tab may have replaced it in the meantime. */
  submit(examId: string): Promise<ExamAttempt | null>;
}

interface State {
  readonly deps: ExamStoreDeps;
  saved: ActiveExam | "variants-missing" | null;
}

function refresh(state: State): void {
  const { storage, store } = state.deps;
  const key = store.activeExamKey();
  const bank = store.bank();
  const read = key === null ? null : storage.local.read(key);
  state.saved = bank && read?.ok && read.value !== null ? readActiveExam(read.value, bank) : null;
}

function active({ deps, saved }: State): ActiveExam | null {
  if (saved === null || saved === "variants-missing") return null;
  return deps.store.exams().some(attempt => attempt.id === saved.id) ? null : saved;
}

function save(state: State, key: string, exam: ActiveExam | null): boolean {
  const { local } = state.deps.storage;
  const wrote = exam ? local.write(key, JSON.stringify(exam)) : local.remove(key);
  if (wrote.ok) state.saved = exam;
  return wrote.ok;
}

async function locked(state: State, task: (key: string) => void): Promise<void> {
  const { deps } = state;
  const key = deps.store.activeExamKey();
  if (key === null) return;
  const done = await deps.storage.exclusive(key, () => {
    if (deps.store.activeExamKey() !== key) return;
    refresh(state);
    task(key);
  });
  if (done.ok) return;
  deps.report(done.error);
  deps.storageSaved(false);
}

function start(state: State, key: string, create: (bank: BankIndex, draw: ExamDraw) => ActiveExam | null): void {
  const { store, clock, random, course, examScope } = state.deps;
  const bank = store.bank();
  const study = store.study();
  if (active(state) || state.saved === "variants-missing" || !bank || !study || store.isStale()) return;
  const exam = create(bank, {
    id: state.deps.newExamId(),
    now: clock.now(),
    records: study.records,
    sampling: store.sampling(),
    random,
    course,
    scope: examScope(bank)
  });
  if (exam) state.deps.storageSaved(save(state, key, exam));
}

function submit(state: State, key: string, examId: string): ExamAttempt | null {
  const { store, clock, sync } = state.deps;
  const exam = active(state);
  const bank = store.bank();
  if (exam?.id !== examId || !bank) return null;
  const attempt = gradeExam(exam, bank, clock.now());
  state.deps.storageSaved(store.recordExam(attempt) && save(state, key, null));
  sync.queue();
  return attempt;
}

export function createExamStore(deps: ExamStoreDeps): ExamStore {
  const state: State = { deps, saved: null };
  return {
    active: () => active(state),
    needsReload: () => state.saved === "variants-missing",
    refresh: () => {
      refresh(state);
    },
    start: config =>
      locked(state, key => {
        start(state, key, (bank, draw) => createExam(bank, config, draw));
      }),
    startPast: config =>
      locked(state, key => {
        start(state, key, (bank, draw) => createPastExam(bank, config, draw));
      }),
    update: transition =>
      locked(state, key => {
        const exam = active(state);
        const next = exam && transition(exam, deps.clock.now());
        if (next && next !== exam) deps.storageSaved(save(state, key, next));
      }),
    discard: () =>
      locked(state, key => {
        if (active(state)) deps.storageSaved(save(state, key, null));
      }),
    async submit(examId) {
      let attempt: ExamAttempt | null = null;
      await locked(state, key => {
        attempt = submit(state, key, examId);
      });
      return attempt;
    }
  };
}
