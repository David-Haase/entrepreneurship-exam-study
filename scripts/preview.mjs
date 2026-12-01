import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import worker from "../dist/server/index.js";
import { createLocalD1 } from "./local-d1.mjs";

const webRoot = fileURLToPath(new URL("../dist/client/", import.meta.url));
const types = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

async function serveAsset(request) {
  const route = new URL(request.url).pathname;
  if (!/^\/(?:assets|slides|papers|slide-previews)\/[A-Za-z0-9._-]+$/.test(route) || !Object.hasOwn(types, path.extname(route))) {
    return new Response(null, { status: 404 });
  }
  const filename = path.join(webRoot, route.slice(1));
  const entry = await stat(filename).catch(() => null);
  if (!entry?.isFile()) return new Response(null, { status: 404 });

  const headers = {
    "Accept-Ranges": "bytes",
    "Content-Type": types[path.extname(filename)],
    "Content-Length": String(entry.size)
  };
  if (request.method === "HEAD" || entry.size === 0) return new Response(null, { headers });

  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") || "");
  if (!range || !(range[1] || range[2])) {
    return new Response(Readable.toWeb(createReadStream(filename)), { headers });
  }
  const start = range[1] ? Number(range[1]) : Math.max(0, entry.size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), entry.size - 1) : entry.size - 1;
  if (start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${entry.size}` } });
  }
  headers["Content-Range"] = `bytes ${start}-${end}/${entry.size}`;
  headers["Content-Length"] = String(end - start + 1);
  return new Response(Readable.toWeb(createReadStream(filename, { start, end })), { status: 206, headers });
}

const { binding } = createLocalD1();
const env = { DB: binding, ASSETS: { fetch: serveAsset } };
const port = Number(process.argv[2] ?? 0);
const host = "127.0.0.1";
const server = createServer(async (incoming, outgoing) => {
  try {
    const origin = `http://${host}:${server.address().port}`;
    const request = new Request(new URL(incoming.url, origin), {
      method: incoming.method,
      headers: incoming.headers,
      body: ["GET", "HEAD"].includes(incoming.method) ? undefined : Readable.toWeb(incoming),
      duplex: "half"
    });
    const response = await worker.fetch(request, env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(response.body, outgoing);
    else outgoing.end();
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(500).end();
    else outgoing.destroy();
  }
});

server.listen(port, host, () => console.log(`http://${host}:${server.address().port}`));
