import type { KeyValueStore, RandomSource } from "./ports.ts";
import type { StorageKeys } from "./storage-keys.ts";

const keyPattern = /^[0-9a-f]{64}$/;

export interface DeviceConnection {
  readonly cleanUrl: string | null;
  readonly link: "none" | "valid" | "invalid";
}

export interface DeviceKey {
  key(): string;
  connect(pageUrl: string): DeviceConnection;
  resumeUrl(pageUrl: string): string;
  replace(): boolean;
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
      const stored = local.read(keys.device);
      const saved = stored.ok && stored.value !== null && keyPattern.test(stored.value) ? stored.value : newKey();
      current = validLink ? supplied : saved;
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
