// In-memory stand-ins for the platform ports, so the state services run under node --test.
import { createBankIndex, noVariants, type BankIndex } from "../../src/client/core/bank.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import type { Bank, Question } from "../../src/client/core/types.ts";
import { createPreferences } from "../../src/client/state/preferences.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import type { BrowserStorage, ExclusiveRunner, KeyValueStore } from "../../src/client/state/ports.ts";
import { err, ok } from "../../src/shared/decode.ts";
import type { ExamAttempt } from "../../src/shared/exams.ts";

export function question(id: string, overrides: Partial<Question> = {}): Question {
  return {
    id,
    lecture: 1,
    kind: "generated",
    stem: `What is ${id}?`,
    options: ["One", "Two", "Three", "Four"],
    answer: 0,
    explanation: `${id} is one.`,
    concept: "Concept",
    page: 3,
    slideTitle: "Slide",
    ...overrides
  };
}

/** A completed exam of `total` questions whose first `correct` answers were right. */
export function finishedExam(
  id: string,
  score: { readonly correct: number; readonly total: number },
  time = { elapsedSec: 600, durationSec: 900 }
): ExamAttempt {
  const items = Array.from({ length: score.total }, (_, index) => ({
    id: `Q${String(index + 1)}`,
    signature: "s".repeat(16),
    sample: 1,
    optionOrder: [0, 1, 2, 3],
    selected: 0,
    correct: index < score.correct
  }));
  return { id, label: "All lectures", completedAt: 0, ...time, items };
}

export const testBank: Bank = {
  schemaVersion: 1,
  id: "unit-bank",
  revision: "content-revision",
  questions: [question("Q1"), question("Q2"), question("Q3")]
};

export const course = { bankId: testBank.id, examDate: null };

export const sampleCourseLabels: CourseLabels = {
  title: "Unit course",
  lectureNames: { "0": "Historical material", "1": "Intro", "2": "Business Models" },
  nameOnlyLectures: [0],
  paperNames: { S24: "Summer 2024" },
  sourceFiles: { slides: { "1": "slides/L1.pdf" }, papers: { S24: "papers/S24.pdf" } }
};

export function indexOf(bank: Bank = testBank): BankIndex {
  return createBankIndex({ bank, custom: false, variants: noVariants }, course);
}

export interface MemoryArea extends KeyValueStore {
  readonly items: Map<string, string>;
  /** While true, every call fails as disabled storage does. */
  failing: boolean;
}

export function memoryArea(): MemoryArea {
  const items = new Map<string, string>();
  const area: MemoryArea = {
    items,
    failing: false,
    read: key => (area.failing ? err({ message: "blocked" }) : ok(items.get(key) ?? null)),
    write: (key, value) => {
      if (area.failing) return err({ message: "blocked" });
      items.set(key, value);
      return ok(null);
    },
    remove: key => {
      if (area.failing) return err({ message: "blocked" });
      items.delete(key);
      return ok(null);
    },
    keys: () => (area.failing ? err({ message: "blocked" }) : ok([...items.keys()]))
  };
  return area;
}

/** Runs each task at once, as a browser does when no other tab holds the lock. */
export const immediateLock: ExclusiveRunner = (_name, task) => {
  task();
  return Promise.resolve(ok(null));
};

export function memoryStorage(exclusive: ExclusiveRunner = immediateLock) {
  const local = memoryArea();
  const session = memoryArea();
  const storage: BrowserStorage = { local, session, exclusive };
  return { local, session, storage };
}

/** Lets pending promise callbacks (lock releases, `finally`) run. */
export const settle = () => new Promise<void>(resolve => setImmediate(resolve));

export function unconnectedPreferences(storage: BrowserStorage, keys = storageKeys("unit", testBank.id)) {
  return createPreferences({
    storage,
    keys,
    clock: { now: () => 1_000 },
    onExternalChange: () => undefined,
    onLocalChange: () => undefined,
    report: error => {
      throw error;
    }
  });
}

export function testPreferences(storage: BrowserStorage, deviceKey: string, keys = storageKeys("unit", testBank.id)) {
  const preferences = unconnectedPreferences(storage, keys);
  void preferences.connect(deviceKey, null);
  return preferences;
}
