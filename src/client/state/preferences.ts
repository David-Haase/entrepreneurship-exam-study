import { isOneOf, parseJson } from "../../shared/decode.ts";
import {
  decodeSavedPreferences,
  mergePreferences,
  preferenceNames,
  preferenceValue,
  type PreferenceName,
  type PreferenceValues,
  type SavedPreferences
} from "../../shared/preferences.ts";
import type { StudyScopeChoices } from "../core/bank.ts";
import { nextStamp } from "../core/records.ts";
import type { BrowserStorage, Clock, KeyValueStore } from "./ports.ts";
import { createSaveQueue, type SaveQueue } from "./save-queue.ts";
import type { StorageKeys } from "./storage-keys.ts";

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

type Values = PreferenceValues & { tourSeen: boolean };

export interface Preferences {
  get<K extends keyof Values>(name: K): Values[K];
  set<K extends keyof Values>(name: K, value: Values[K]): void;
  connect(deviceKey: string, previousKey: string | null): Promise<boolean>;
  resetFromStorage(): void;
  reconcile(): void;
  merge(incoming: SavedPreferences): boolean;
  snapshot(): SavedPreferences | undefined;
}

interface PreferencesDeps {
  readonly storage: BrowserStorage;
  readonly keys: StorageKeys;
  readonly clock: Pick<Clock, "now">;
  onExternalChange(names: readonly PreferenceName[]): void;
  onLocalChange(): void;
  readonly report: (error: unknown) => void;
}

interface ProfilePreferences {
  readonly key: string;
  readonly queue: SaveQueue;
  saved: SavedPreferences;
}

function readValue(area: KeyValueStore, key: string): string | null {
  const read = area.read(key);
  return read.ok ? read.value : null;
}

function readSaved(area: KeyValueStore, key: string): SavedPreferences {
  const text = readValue(area, key);
  const parsed = text === null ? null : parseJson(text);
  return (parsed?.ok && decodeSavedPreferences(parsed.value)) || {};
}

function readLegacy(area: KeyValueStore, keys: StorageKeys): SavedPreferences {
  const entries = preferenceNames.flatMap(name => {
    const text = readValue(area, keys.legacyPreferences[name]);
    if (text === null) return [];
    const value = text === "true" || text === "false" ? text === "true" : text;
    const entry = { value, updatedAt: 0 };
    return decodeSavedPreferences({ [name]: entry }) ? [[name, entry]] : [];
  });
  return decodeSavedPreferences(Object.fromEntries(entries)) ?? {};
}

async function migrateLegacy(deps: PreferencesDeps, key: string, legacy: SavedPreferences): Promise<boolean> {
  if (!Object.keys(legacy).length) return true;
  const { storage, keys } = deps;
  let migrated = false;
  const result = await storage.exclusive(key, () => {
    // Legacy choices have no timestamp. A saved profile choice takes priority.
    const current = readSaved(storage.local, key);
    if (!storage.local.write(key, JSON.stringify({ ...legacy, ...current })).ok) return;
    migrated = preferenceNames.every(name => storage.local.remove(keys.legacyPreferences[name]).ok);
  });
  if (!result.ok) deps.report(result.error);
  return migrated;
}

function applyIncoming(deps: PreferencesDeps, profile: ProfilePreferences, incoming: SavedPreferences): boolean {
  const before = profile.saved;
  const saved = mergePreferences(before, incoming);
  if (saved === before) return false;
  profile.saved = saved;
  const changed = preferenceNames.filter(name => preferenceValue(before, name) !== preferenceValue(saved, name));
  if (changed.length) deps.onExternalChange(changed);
  return true;
}

function persist(deps: PreferencesDeps, profile: ProfilePreferences): void {
  const { local, session } = deps.storage;
  const stored = readSaved(local, profile.key);
  applyIncoming(deps, profile, stored);
  if (Object.keys(profile.saved).length === 0) return;
  if (stored === mergePreferences(stored, profile.saved) || local.write(profile.key, JSON.stringify(profile.saved)).ok)
    session.remove(profile.key);
}

function getPreference<K extends keyof Values>(deps: PreferencesDeps, saved: SavedPreferences, name: K): Values[K];
function getPreference(deps: PreferencesDeps, saved: SavedPreferences, name: keyof Values): Values[keyof Values] {
  return name === "tourSeen"
    ? readValue(deps.storage.local, deps.keys.tourSeen) === "seen"
    : preferenceValue(saved, name);
}

function saveChoice<K extends keyof Values>(
  deps: PreferencesDeps,
  profile: ProfilePreferences,
  name: K,
  value: Values[K]
): void {
  const { local, session } = deps.storage;
  if (name === "tourSeen") {
    if (value) local.write(deps.keys.tourSeen, "seen");
    else local.remove(deps.keys.tourSeen);
    return;
  }
  applyIncoming(deps, profile, readSaved(local, profile.key));
  const updatedAt = nextStamp(deps.clock.now(), profile.saved[name]?.updatedAt);
  const incoming = decodeSavedPreferences({ [name]: { value, updatedAt } });
  if (!incoming) return;
  profile.saved = mergePreferences(profile.saved, incoming);
  session.write(profile.key, JSON.stringify(profile.saved));
  profile.queue.request();
  deps.onLocalChange();
}

export function createPreferences(deps: PreferencesDeps): Preferences {
  const { storage, keys } = deps;
  let profile: ProfilePreferences | null = null;
  const activate = (key: string, saved: SavedPreferences) => {
    const active: ProfilePreferences = {
      key,
      saved,
      queue: createSaveQueue(
        storage.exclusive,
        key,
        () => {
          if (profile === active) persist(deps, active);
        },
        deps.report
      )
    };
    profile = active;
    return active;
  };
  return {
    get: name => getPreference(deps, profile?.saved ?? {}, name),
    set: (name, value) => {
      if (profile) saveChoice(deps, profile, name, value);
    },
    connect(deviceKey, previousKey) {
      const key = keys.profilePreferences(deviceKey);
      const migrationKey = keys.profilePreferences(previousKey ?? deviceKey);
      const legacy = readLegacy(storage.local, keys);
      const stored = readSaved(storage.local, key);
      const initial = migrationKey === key ? { ...legacy, ...stored } : stored;
      const pending = readSaved(storage.session, key);
      const active = activate(key, mergePreferences(initial, pending));
      const migration = migrateLegacy(deps, migrationKey, legacy);
      if (Object.keys(pending).length) active.queue.request();
      return migration;
    },
    resetFromStorage() {
      if (!profile) return;
      storage.session.remove(profile.key);
      activate(profile.key, {});
    },
    reconcile() {
      if (profile) applyIncoming(deps, profile, readSaved(storage.local, profile.key));
    },
    merge(incoming) {
      if (!profile) return false;
      applyIncoming(deps, profile, readSaved(storage.local, profile.key));
      if (!applyIncoming(deps, profile, incoming)) return false;
      storage.session.write(profile.key, JSON.stringify(profile.saved));
      profile.queue.request();
      return true;
    },
    snapshot() {
      return profile && Object.keys(profile.saved).length ? profile.saved : undefined;
    }
  };
}
