// The only client module that draws random values. `random()` reads `Math.random` per call so seeded test clocks and
// RNGs stay in sync with the study queue and option shuffles.
import type { Clock, RandomSource } from "./ports.ts";

export function random(): number {
  return Math.random();
}

export function createWriterId(clock: Pick<Clock, "now">): string {
  return `${String(clock.now())}-${random().toString(36).slice(2)}`;
}

export const cryptoRandom: RandomSource = {
  next: random,
  hex(bytes) {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, "0")).join(
      ""
    );
  }
};
