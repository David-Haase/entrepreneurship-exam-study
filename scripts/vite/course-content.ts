import type { Connect, Plugin, ViteDevServer } from "vite";
import { courseProblems, coursePaths, defaultCourseId, loadCourse, type Course } from "../lib/course.ts";

const servedFiles = (course: Course) => ({
  "/questions.json": course.bankJson,
  "/variants_patch.json": course.variantsJson
});

/** Netlify advertises byte ranges on every static file, including HEAD responses; Vite's static server only does so on GET. */
const acceptRanges: Connect.NextHandleFunction = (_request, response, next) => {
  response.setHeader("Accept-Ranges", "bytes");
  next();
};

/** Serves a course: its public files at the site root, its bank and scenario variants as JSON, and the bank bootstrap in index.html. */
export function courseContent(id = defaultCourseId): Plugin {
  const paths = coursePaths(id);
  let course: Course | undefined;
  const load = () => {
    const loaded = loadCourse(id);
    const problems = courseProblems(loaded, id);
    if (problems.length) throw new Error(`Course ${id} is inconsistent:\n${problems.join("\n")}`);
    course = loaded;
    return loaded;
  };
  const current = () => course ?? load();

  return {
    name: "course-content",
    config: () => ({ publicDir: paths.publicDir }),
    buildStart() {
      load();
      this.addWatchFile(paths.questions);
      this.addWatchFile(paths.variants);
    },
    transformIndexHtml: () => [
      {
        tag: "script",
        attrs: { id: "questions", type: "application/json" },
        children: current().bootstrapJson,
        injectTo: "body"
      }
    ],
    configureServer(server: ViteDevServer) {
      server.middlewares.use(acceptRanges);
      server.watcher.add([paths.questions, paths.variants]);
      server.watcher.on("change", file => {
        if (file !== paths.questions && file !== paths.variants) return;
        load();
        server.ws.send({ type: "full-reload" });
      });
      server.middlewares.use((request, response, next) => {
        const body = Object.entries(servedFiles(current())).find(
          ([route]) => route === request.url?.split("?")[0]
        )?.[1];
        if (body === undefined) {
          next();
          return;
        }
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.end(body);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use(acceptRanges);
    },
    generateBundle() {
      for (const [route, source] of Object.entries(servedFiles(current()))) {
        this.emitFile({ type: "asset", fileName: route.slice(1), source });
      }
    }
  };
}
