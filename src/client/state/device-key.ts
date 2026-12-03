// The private device key: it names the progress profile in storage and authorises sync. A resume link
// (`/#pair=<key>`) opens the same profile on another device.
import type { KeyValueStore, RandomSource } from "./ports.ts";
import type { StorageKeys } from "./storage-keys.ts";

const keyPattern = /^[0-9a-f]{64}$/;

export interface DeviceConnection {
  /** The page URL without the resume link, when the URL carried one. */
  readonly cleanUrl: string | null;
  /** none: no `#pair`; valid: this tab now uses the linked key; invalid: the link was incomplete. */
  readonly link: "none" | "valid" | "invalid";
}

export interface DeviceKey {
  /** The key in use; empty until `connect`. */
  key(): string;
  /** Takes the key from the resume link or storage, or creates one; stores it for the next visit. */
  connect(pageUrl: string): DeviceConnection;
  resumeUrl(pageUrl: string): string;
  /** Stores a new key for the next load ("Start fresh"); false when storage refused it. */
  replace(): boolean;
  /** Whether another tab stored a different valid key, so this tab must reload. */
  isOtherKey(value: string | null): boolean;
}

export function createDeviceKey(local: KeyValueStore, keys: StorageKeys, random: Pick<RandomSource, "hex">): DeviceKey {
  let current = "";
  const newKey = () => random.hex(32);
  return {
    key: () => current,
    connect(pageUrl) {
      const url = new URL(pageUrl);
      const supplied = new URLSearchParams(url.hash.slice(1)).get("pair");
      const validLink = supplied !== null && keyPattern.test(supplied);
      // Unreadable storage only means this visit cannot reuse the saved profile.
      const stored = local.read(keys.device);
      const saved = stored.ok && stored.value !== null && keyPattern.test(stored.value) ? stored.value : newKey();
      current = validLink ? supplied : saved;
      // If storage refuses the key, copying the resume link still lets the user reopen this profile.
      local.write(keys.device, current);
      if (supplied === null) return { cleanUrl: null, link: "none" };
      url.hash = "";
      return { cleanUrl: url.href, link: validLink ? "valid" : "invalid" };
    },
    resumeUrl(pageUrl) {
      const url = new URL("/", pageUrl);
      url.hash = new URLSearchParams({ pair: current }).toString();
      return url.href;
    },
    replace: () => local.write(keys.device, newKey()).ok,
    isOtherKey: value => value !== null && keyPattern.test(value) && value !== current
  };
}
