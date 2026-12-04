import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { createLogger, createServer, type ViteDevServer } from "vite";
import { coursePaths, defaultCourseId } from "../../scripts/lib/course.ts";
import { readJson } from "../../scripts/lib/json.ts";
import { courseContent } from "../../scripts/vite/course-content.ts";
import type { CourseMeta } from "../../src/shared/course.ts";

/** A copy of the default course under its own folder (public files linked), removed after the test. */
function scratchCourse(t: TestContext) {
  const id = `scratch-${String(process.pid)}`;
  const from = coursePaths(defaultCourseId);
  const paths = coursePaths(id);
  mkdirSync(paths.root);
  t.after(() => {
    rmSync(paths.root, { recursive: true, force: true });
  });
  copyFileSync(from.questions, paths.questions);
  copyFileSync(from.variants, paths.variants);
  symlinkSync(from.publicDir, paths.publicDir);
  const meta: CourseMeta = { ...(readJson(from.course) as CourseMeta), id };
  writeFileSync(paths.course, JSON.stringify(meta));
  return { id, paths, meta };
}

/** A dev server with only the course plugin; it records what it logs as errors and sends to the browser. */
async function devServer(t: TestContext, id: string) {
  const errors: string[] = [];
  const logger = createLogger("silent");
  logger.error = message => errors.push(message);
  const server: ViteDevServer = await createServer({
    configFile: false,
    root: "src/client",
    logLevel: "silent",
    customLogger: logger,
    server: { middlewareMode: true, watch: null, ws: false },
    plugins: [courseContent(id)]
  });
  t.after(() => server.close());
  const sent: unknown[] = [];
  t.mock.method(server.ws, "send", (payload: unknown) => sent.push(payload));
  const virtualCourse = async () => (await server.environments.client.transformRequest("virtual:course"))?.code ?? "";
  return { server, errors, sent, virtualCourse };
}

test("the dev server reports a broken course.json, keeps the last good course and serves the fixed one", async t => {
  const { id, paths, meta } = scratchCourse(t);
  const { server, errors, sent, virtualCourse } = await devServer(t, id);
  assert.match(await virtualCourse(), new RegExp(id));

  writeFileSync(paths.course, "{ broken");
  server.watcher.emit("change", paths.course);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /course\.json/);
  assert.ok(sent.some(payload => (payload as { type?: string }).type === "error"));
  assert.match(await virtualCourse(), new RegExp(id));

  const edited = { ...meta, tour: { ...meta.tour, slide: { ...meta.tour.slide, title: "Edited" } } };
  writeFileSync(paths.course, JSON.stringify(edited));
  server.watcher.emit("change", paths.course);
  assert.equal(errors.length, 1);
  assert.deepEqual(sent.at(-1), { type: "full-reload" });
  assert.match(await virtualCourse(), /"title":"Edited"/);
});
