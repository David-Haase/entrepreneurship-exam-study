import { isBoolean, isCount, isObject, isOneOf } from "./decode.ts";

export const themeChoices = ["system", "light", "dark"] as const;
export type ThemeChoice = (typeof themeChoices)[number];
export const chartViews = ["today", "week", "activity", "exams"] as const;
export type ChartView = (typeof chartViews)[number];
export const questionOrders = ["slide", "shuffle", "random"] as const;
export type QuestionOrder = (typeof questionOrders)[number];

interface Preference<T> {
  readonly defaultValue: T;
  accepts(value: unknown): value is T;
}

function choice<T extends string>(choices: readonly T[], defaultValue: T): Preference<T> {
  return { defaultValue, accepts: (value): value is T => isOneOf(choices, value) };
}

const off: Preference<boolean> = { defaultValue: false, accepts: isBoolean };
const preferenceDefinitions = {
  sidebarCollapsed: off,
  sourcesOpen: off,
  slidePreview: {
    defaultValue: null,
    accepts: (value: unknown): value is boolean | null => value === null || isBoolean(value)
  },
  shortcuts: { ...off, defaultValue: true },
  questionOrder: choice(questionOrders, "slide"),
  reviewsPaused: off,
  includeOptionalPapers: off,
  includeHistorical: off,
  excludeLectureQuestions: off,
  chartView: {
    defaultValue: null,
    accepts: (value: unknown): value is ChartView | null => value === null || isOneOf(chartViews, value)
  },
  theme: choice(themeChoices, "system")
} satisfies Record<string, Preference<unknown>>;

export type PreferenceName = keyof typeof preferenceDefinitions;
export const preferenceNames = Object.keys(preferenceDefinitions).filter((name): name is PreferenceName =>
  Object.hasOwn(preferenceDefinitions, name)
);

type Accepted<T> = T extends Preference<infer Value> ? Value : never;
export type PreferenceValues = { [K in PreferenceName]: Accepted<(typeof preferenceDefinitions)[K]> };
const definitions: { readonly [K in PreferenceName]: Preference<PreferenceValues[K]> } = preferenceDefinitions;

interface SavedPreference<T> {
  readonly value: T;
  readonly updatedAt: number;
}
type PreferenceEntries = { [K in PreferenceName]?: SavedPreference<PreferenceValues[K]> };
export type SavedPreferences = Readonly<PreferenceEntries>;

export function preferenceValue<K extends PreferenceName>(saved: SavedPreferences, name: K): PreferenceValues[K] {
  const entry = saved[name];
  return entry === undefined ? definitions[name].defaultValue : entry.value;
}

function decodeEntry(out: PreferenceEntries, name: PreferenceName, input: unknown): boolean {
  if (!isObject(input) || Object.keys(input).length !== 2) return false;
  const { value, updatedAt } = input;
  if (!isCount(updatedAt) || !definitions[name].accepts(value)) return false;
  Object.assign(out, { [name]: { value, updatedAt } });
  return true;
}

export function decodeSavedPreferences(input: unknown): SavedPreferences | null {
  if (!isObject(input)) return null;
  const out: PreferenceEntries = {};
  for (const name of preferenceNames) {
    if (Object.hasOwn(input, name) && !decodeEntry(out, name, input[name])) return null;
  }
  return Object.keys(out).length === Object.keys(input).length ? out : null;
}

function mergeEntry<K extends PreferenceName>(out: PreferenceEntries, name: K, next: PreferenceEntries[K]): boolean {
  if (!next) return false;
  const previous = out[name];
  if (
    previous &&
    (previous.updatedAt > next.updatedAt ||
      (previous.updatedAt === next.updatedAt && String(previous.value) >= String(next.value)))
  )
    return false;
  out[name] = next;
  return true;
}

export function mergePreferences(current: SavedPreferences, incoming: SavedPreferences): SavedPreferences {
  const out: PreferenceEntries = { ...current };
  let changed = false;
  for (const name of preferenceNames) {
    if (mergeEntry(out, name, incoming[name])) changed = true;
  }
  return changed ? out : current;
}
