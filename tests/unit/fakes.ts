// In-memory stand-ins for the platform ports, so the state services run under node --test.
import { createBankIndex, noVariants, type BankIndex } from "../../src/client/core/bank.ts";
import type { Bank, Question } from "../../src/client/core/types.ts";
import type { BrowserStorage, ExclusiveRunner, KeyValueStore } from "../../src/client/state/ports.ts";
import { err, ok } from "../../src/shared/decode.ts";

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

export const testBank: Bank = {
  schemaVersion: 1,
  id: "unit-bank",
  title: "Unit bank",
  questions: [question("Q1"), question("Q2"), question("Q3")]
};

export const course = { id: testBank.id, aliases: undefined };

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
    }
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
