// Every localStorage and sessionStorage name the app uses. They are part of the storage contract: renaming one loses
// what browsers have saved under it (docs/architecture.md).
import { encodeStorageId } from "../core/fingerprint.ts";

export const preferenceNames = [
  "sidebarCollapsed",
  "sourcesOpen",
  "slidePreview",
  "shortcuts",
  "chartView",
  "tourSeen"
] as const;
export type PreferenceName = (typeof preferenceNames)[number];
/** The preferences a change in another tab applies to this tab too. */
const sharedPreferences: readonly PreferenceName[] = ["sidebarCollapsed", "slidePreview", "sourcesOpen", "shortcuts"];

/** The keys of one profile (device key) and bank. */
export interface ProfileKeys {
  /** localStorage: the progress document; sessionStorage: this tab's view. Also the name of the save lock. */
  readonly progress: string;
  /** localStorage: the sampling choice. */
  readonly samples: string;
  /** sessionStorage: progress a save has not written yet, kept across a reload. */
  readonly pending: string;
}

export interface StorageKeys {
  readonly device: string;
  /** The imported bank, stored per course bank. */
  readonly customBank: string;
  readonly preferences: Readonly<Record<PreferenceName, string>>;
  profile(deviceKey: string, bankId: string): ProfileKeys;
}

/** `prefix` names the course: `tum-entrepreneurship` keeps the names this course has always used. */
export function storageKeys(prefix: string, courseBankId: string): StorageKeys {
  return {
    device: `${prefix}-device-sync-v1`,
    customBank: `${prefix}-custom-bank-v2/${encodeStorageId(courseBankId)}`,
    preferences: {
      sidebarCollapsed: `${prefix}-sidebar-v1`,
      sourcesOpen: `${prefix}-show-sources-v1`,
      slidePreview: `${prefix}-slide-preview-v1`,
      shortcuts: `${prefix}-study-shortcuts-v1`,
      chartView: `${prefix}-chart-view-v1`,
      tourSeen: `${prefix}-quick-tour-v2`
    },
    profile(deviceKey, bankId) {
      const progress = `${prefix}-study-profile-v2/${deviceKey}/${encodeStorageId(bankId)}`;
      return { progress, samples: `${progress}/scenario-samples`, pending: `${progress}/pending-progress` };
    }
  };
}

export type StorageChange =
  | { readonly kind: "preference"; readonly name: PreferenceName }
  | { readonly kind: "device" }
  | { readonly kind: "custom-bank" }
  | { readonly kind: "progress" }
  | { readonly kind: "other" };

/**
 * What a `storage` event from another tab changed. A null key means the other tab cleared storage; it counts as a
 * change of the imported bank, as it always has.
 */
export function classifyStorageChange(
  keys: StorageKeys,
  key: string | null,
  profile: ProfileKeys | null
): StorageChange {
  const name = sharedPreferences.find(preference => keys.preferences[preference] === key);
  if (name) return { kind: "preference", name };
  if (key === keys.device) return { kind: "device" };
  if (key === keys.customBank || key === null) return { kind: "custom-bank" };
  if (profile && (key === profile.progress || key === profile.samples)) return { kind: "progress" };
  return { kind: "other" };
}
