// Coalesced saves of one key under its cross-tab lock.
import type { ExclusiveRunner } from "./ports.ts";

export interface SaveQueue {
  request(): void;
}

/**
 * A request while a save waits for the lock joins that save, which reads the latest state when it runs. A request
 * once the save has started (or while it settles) runs one more save afterwards, so no change is left unsaved.
 */
export function createSaveQueue(
  exclusive: ExclusiveRunner,
  name: string,
  save: () => void,
  report: (error: unknown) => void
): SaveQueue {
  let phase: "idle" | "waiting" | "saving" = "idle";
  let again = false;
  const run = () => {
    phase = "saving";
    again = false;
    save();
  };
  const start = async () => {
    phase = "waiting";
    const result = await exclusive(name, run);
    if (!result.ok) report(result.error);
    phase = "idle";
    if (again) void start();
  };
  return {
    request() {
      if (phase === "idle") void start();
      else if (phase === "saving") again = true;
    }
  };
}
