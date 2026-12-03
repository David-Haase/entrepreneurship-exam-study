// The only client module that reads the system clock.
import type { Clock } from "./ports.ts";

export const systemClock: Clock = {
  now: () => Date.now(),
  date: () => new Date(),
  preciseNow: () => performance.timeOrigin + performance.now()
};
