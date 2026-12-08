import { isOneOf } from "../../shared/decode.ts";
import type { StudyScopeChoices } from "../core/bank.ts";
import { themeChoices, type ThemeChoice } from "../core/theme.ts";
import { chartViews, questionOrders, type ChartView, type QuestionOrder } from "../core/types.ts";
import type { KeyValueStore } from "./ports.ts";
import { preferenceNames, type PreferenceName, type StorageKeys } from "./storage-keys.ts";

export interface PreferenceValues {
  readonly sidebarCollapsed: boolean;
  readonly sourcesOpen: boolean;
  readonly slidePreview: boolean | null;
  readonly shortcuts: boolean;
  readonly questionOrder: QuestionOrder;
  readonly reviewsPaused: boolean;
  readonly includeOptionalPapers: boolean;
  readonly includeHistorical: boolean;
  readonly excludeLectureQuestions: boolean;
  readonly chartView: ChartView | null;
  readonly tourSeen: boolean;
  readonly theme: ThemeChoice;
}

interface Codec<T> {
  decode(text: string | null): T;
  encode(value: T): string | null;
}

const flag: Codec<boolean> = { decode: text => text === "true", encode: String };
const codecs: { readonly [K in PreferenceName]: Codec<PreferenceValues[K]> } = {
  sidebarCollapsed: flag,
  sourcesOpen: flag,
  slidePreview: {
    decode: text => (text === "true" || text === "false" ? text === "true" : null),
    encode: value => (value === null ? null : String(value))
  },
  shortcuts: { decode: text => text !== "false", encode: String },
  questionOrder: { decode: text => (isOneOf(questionOrders, text) ? text : "slide"), encode: value => value },
  reviewsPaused: flag,
  includeOptionalPapers: flag,
  includeHistorical: flag,
  excludeLectureQuestions: flag,
  chartView: { decode: text => (isOneOf(chartViews, text) ? text : null), encode: value => value },
  tourSeen: { decode: text => text === "seen", encode: value => (value ? "seen" : null) },
  theme: {
    decode: text => (isOneOf(themeChoices, text) ? text : "system"),
    encode: value => (value === "system" ? null : value)
  }
};

export const studyScopePreferences = [
  "includeOptionalPapers",
  "includeHistorical",
  "excludeLectureQuestions"
] as const satisfies readonly PreferenceName[];
export type StudyScopePreference = (typeof studyScopePreferences)[number];

export function isStudyScopePreference(name: PreferenceName): name is StudyScopePreference {
  return isOneOf(studyScopePreferences, name);
}

export function studyScopeChoices(preferences: Pick<Preferences, "get">): StudyScopeChoices {
  return {
    optionalPapers: preferences.get("includeOptionalPapers"),
    historical: preferences.get("includeHistorical"),
    lectureQuestions: !preferences.get("excludeLectureQuestions")
  };
}

export interface Preferences {
  get<K extends PreferenceName>(name: K): PreferenceValues[K];
  set<K extends PreferenceName>(name: K, value: PreferenceValues[K]): void;
  receive(name: PreferenceName, text: string | null): void;
  resetFromStorage(): void;
}

interface Cell<T> {
  get(): T;
  set(value: T): void;
  receive(text: string | null): void;
}

function createCell<T>(local: KeyValueStore, key: string, codec: Codec<T>): Cell<T> {
  let known: { value: T } | null = null;
  return {
    get() {
      const stored = known ? null : local.read(key);
      known ??= { value: codec.decode(stored?.ok ? stored.value : null) };
      return known.value;
    },
    set(value) {
      known = { value };
      const text = codec.encode(value);
      if (text === null) local.remove(key);
      else local.write(key, text);
    },
    receive(text) {
      known = { value: codec.decode(text) };
    }
  };
}

export function createPreferences(local: KeyValueStore, keys: StorageKeys): Preferences {
  const cell = <K extends PreferenceName>(name: K): Cell<PreferenceValues[K]> =>
    createCell(local, keys.preferences[name], codecs[name]);
  const cells: { readonly [K in PreferenceName]: Cell<PreferenceValues[K]> } = {
    sidebarCollapsed: cell("sidebarCollapsed"),
    sourcesOpen: cell("sourcesOpen"),
    slidePreview: cell("slidePreview"),
    shortcuts: cell("shortcuts"),
    questionOrder: cell("questionOrder"),
    reviewsPaused: cell("reviewsPaused"),
    includeOptionalPapers: cell("includeOptionalPapers"),
    includeHistorical: cell("includeHistorical"),
    excludeLectureQuestions: cell("excludeLectureQuestions"),
    chartView: cell("chartView"),
    tourSeen: cell("tourSeen"),
    theme: cell("theme")
  };
  return {
    get: name => cells[name].get(),
    set: (name, value) => {
      cells[name].set(value);
    },
    receive: (name, text) => {
      cells[name].receive(text);
    },
    resetFromStorage: () => {
      for (const name of preferenceNames) cells[name].receive(null);
    }
  };
}
