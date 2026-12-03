// The device preferences: one typed store over their localStorage values. A failed write keeps the choice for this
// tab; another tab's change arrives through `receive`.
import { isOneOf } from "../../shared/decode.ts";
import type { KeyValueStore } from "./ports.ts";
import type { PreferenceName, StorageKeys } from "./storage-keys.ts";

export const chartViews = ["today", "week", "activity"] as const;
export type ChartView = (typeof chartViews)[number];

export interface PreferenceValues {
  readonly sidebarCollapsed: boolean;
  readonly sourcesOpen: boolean;
  /** null: follow the screen size. */
  readonly slidePreview: boolean | null;
  readonly shortcuts: boolean;
  /** null: let the chart choose. */
  readonly chartView: ChartView | null;
  readonly tourSeen: boolean;
}

interface Codec<T> {
  decode(text: string | null): T;
  /** null removes the key. */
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
  chartView: { decode: text => (isOneOf(chartViews, text) ? text : null), encode: value => value },
  tourSeen: { decode: text => text === "seen", encode: value => (value ? "seen" : null) }
};

export interface Preferences {
  get<K extends PreferenceName>(name: K): PreferenceValues[K];
  set<K extends PreferenceName>(name: K, value: PreferenceValues[K]): void;
  /** Takes the text another tab stored (from a `storage` event). */
  receive(name: PreferenceName, text: string | null): void;
}

/** One preference: decoded on first use, then kept in memory, so a failed write still holds for this tab. */
interface Cell<T> {
  get(): T;
  set(value: T): void;
  receive(text: string | null): void;
}

function createCell<T>(local: KeyValueStore, key: string, codec: Codec<T>): Cell<T> {
  let known: { value: T } | null = null;
  return {
    get() {
      // Unreadable storage reads as "not set", so the default applies.
      const stored = known ? null : local.read(key);
      known ??= { value: codec.decode(stored?.ok ? stored.value : null) };
      return known.value;
    },
    set(value) {
      known = { value };
      const text = codec.encode(value);
      // A failed write keeps the choice in this tab only.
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
    chartView: cell("chartView"),
    tourSeen: cell("tourSeen")
  };
  return {
    get: name => cells[name].get(),
    set: (name, value) => {
      cells[name].set(value);
    },
    receive: (name, text) => {
      cells[name].receive(text);
    }
  };
}
