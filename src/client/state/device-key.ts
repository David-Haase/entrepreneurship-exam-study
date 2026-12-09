import type { BrowserStorage, RandomSource } from "./ports.ts";
import { clearAppKeys, type StorageKeys } from "./storage-keys.ts";

const keyPattern = /^[0-9a-f]{64}$/;

export interface DeviceConnection {
  readonly cleanUrl: string | null;
  readonly saved: boolean;
  readonly link: "none" | "valid" | "invalid";
}

export interface DeviceKey {
  key(): string;
  connect(pageUrl: string): Promise<DeviceConnection>;
  resumeUrl(pageUrl: string): string;
  replace(): boolean;
  isOtherKey(value: string | null): boolean;
}

function storedKey(storage: Pick<BrowserStorage, "local">, keys: StorageKeys): string | null {
  const stored = storage.local.read(keys.device);
  return stored.ok && stored.value !== null && keyPattern.test(stored.value) ? stored.value : null;
}

function connectionResult(url: URL, supplied: string | null, validLink: boolean, saved: boolean): DeviceConnection {
  if (supplied === null) return { cleanUrl: null, link: "none", saved };
  if (validLink && !saved) return { cleanUrl: null, link: "valid", saved };
  url.hash = "";
  return { cleanUrl: url.href, link: validLink ? "valid" : "invalid", saved };
}

export function createDeviceKey(
  storage: Pick<BrowserStorage, "local" | "session">,
  keys: StorageKeys,
  random: Pick<RandomSource, "hex">,
  prepareProfile: (key: string, previousKey: string | null) => Promise<boolean>
): DeviceKey {
  let current = "";
  const newKey = () => random.hex(32);
  return {
    key: () => current,
    async connect(pageUrl) {
      const url = new URL(pageUrl);
      const supplied = new URLSearchParams(url.hash.slice(1)).get("pair");
      const validLink = supplied !== null && keyPattern.test(supplied);
      const previousKey = storedKey(storage, keys);
      const key = validLink ? supplied : (previousKey ?? newKey());
      const prepared = await prepareProfile(key, previousKey);
      const latestKey = storedKey(storage, keys);
      if (!validLink && latestKey && latestKey !== key) {
        // Another tab paired while this one was preparing its legacy preferences.
        await prepareProfile(latestKey, latestKey);
        current = latestKey;
      } else {
        current = key;
        if (prepared) storage.local.write(keys.device, key);
      }
      return connectionResult(url, supplied, validLink, storedKey(storage, keys) === current);
    },
    resumeUrl(pageUrl) {
      const url = new URL("/", pageUrl);
      url.hash = new URLSearchParams({ pair: current }).toString();
      return url.href;
    },
    replace() {
      const cleared = clearAppKeys(storage, keys.prefix);
      if (!cleared.ok) return false;
      const next = newKey();
      if (!storage.local.write(keys.device, next).ok) return false;
      current = next;
      return true;
    },
    isOtherKey: value => value !== null && keyPattern.test(value) && value !== current
  };
}
