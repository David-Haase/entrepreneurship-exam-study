// Storage key names are part of the persistence contract; renaming one drops saved browser state.
import { encodeStorageId } from "../core/fingerprint.ts";

export const preferenceNames = [
  "sidebarCollapsed",
  "sourcesOpen",
  "slidePreview",
  "shortcuts",
  "questionOrder",
  "chartView",
  "tourSeen"
] as const;
export type PreferenceName = (typeof preferenceNames)[number];
const sharedPreferences: readonly PreferenceName[] = [
  "sidebarCollapsed",
  "slidePreview",
  "sourcesOpen",
  "shortcuts",
  "questionOrder"
];

export interface ProfileKeys {
  readonly progress: string;
  readonly samples: string;
  readonly pending: string;
}

export interface StorageKeys {
  readonly device: string;
  readonly customBank: string;
  readonly preferences: Readonly<Record<PreferenceName, string>>;
  profile(deviceKey: string, bankId: string): ProfileKeys;
}

export function storageKeys(prefix: string, courseBankId: string): StorageKeys {
  return {
    device: `${prefix}-device-sync-v1`,
    customBank: `${prefix}-custom-bank-v2/${encodeStorageId(courseBankId)}`,
    preferences: {
      sidebarCollapsed: `${prefix}-sidebar-v1`,
      sourcesOpen: `${prefix}-show-sources-v1`,
      slidePreview: `${prefix}-slide-preview-v1`,
      shortcuts: `${prefix}-study-shortcuts-v1`,
      questionOrder: `${prefix}-question-order-v1`,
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

export function classifyStorageChange(
  keys: StorageKeys,
  key: string | null,
  profile: ProfileKeys | null
): StorageChange {
  const name = sharedPreferences.find(preference => keys.preferences[preference] === key);
  if (name) return { kind: "preference", name };
  if (key === keys.device) return { kind: "device" };
  // A null storage-event key means another tab cleared storage, which also clears any imported bank.
  if (key === keys.customBank || key === null) return { kind: "custom-bank" };
  if (profile && (key === profile.progress || key === profile.samples)) return { kind: "progress" };
  return { kind: "other" };
}
