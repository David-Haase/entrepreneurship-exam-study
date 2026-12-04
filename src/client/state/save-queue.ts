import type { ExclusiveRunner } from "./ports.ts";

export interface SaveQueue {
  request(): void;
}

// Coalesce requests waiting for the lock; queue one follow-up save if a request arrives mid-save.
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
