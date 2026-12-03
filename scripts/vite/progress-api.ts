import { Buffer } from "node:buffer";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { Connect, Plugin } from "vite";
import { createLocalProgressApi } from "../../src/server/progress/local.ts";
import { progressApiPath } from "../../src/shared/progress.ts";

type ProgressApi = ReturnType<typeof createLocalProgressApi>;

/** Serves `/api/progress` on the dev and preview servers from an in-memory store, in place of Netlify → Lambda → S3. */
export function localProgressApi(): Plugin {
  const middleware = (): Connect.NextHandleFunction => {
    const api = createLocalProgressApi();
    return (request, response, next) => {
      if (request.url?.split("?")[0] === progressApiPath) respond(api, request, response).catch(next);
      else next();
    };
  };
  return {
    name: "local-progress-api",
    configureServer(server) {
      server.middlewares.use(middleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware());
    }
  };
}

async function respond(api: ProgressApi, request: IncomingMessage, response: ServerResponse) {
  const method = request.method ?? "GET";
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const body =
    method === "GET" || method === "HEAD" ? undefined : (Readable.toWeb(request) as ReadableStream<Uint8Array>);
  const result = await api(
    new Request(new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`), {
      method,
      headers,
      body,
      duplex: "half"
    })
  );
  response.statusCode = result.status;
  result.headers.forEach((value, name) => response.setHeader(name, value));
  response.end(Buffer.from(await result.arrayBuffer()));
}
