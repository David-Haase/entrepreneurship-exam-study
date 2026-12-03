import { progressApiPath } from "../../shared/progress.ts";
import { handleProgress, type ProgressStore } from "./api.ts";
import { createMemoryProgressStore } from "./memory-store.ts";
import { createProgressProxy, type ProgressTransport, type UpstreamRequest } from "./proxy.ts";

/** Hands upstream calls straight to `handleProgress`, in place of the Lambda invocation. */
export function createInProcessTransport(store: ProgressStore): ProgressTransport {
  const upstream = ({ method, query, headers, body, signal }: UpstreamRequest) =>
    handleProgress(
      new Request(`https://progress.invalid${progressApiPath}?${query}`, { method, headers, body, signal }),
      store
    );
  return { connect: () => Promise.resolve(upstream) };
}

/** A local stand-in for Netlify → Lambda → S3 that keeps progress in memory for the life of the process. */
export function createLocalProgressApi(): (request: Request) => Promise<Response> {
  return createProgressProxy(createInProcessTransport(createMemoryProgressStore()));
}
