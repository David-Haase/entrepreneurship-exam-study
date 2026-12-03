import type { Connect, Plugin, ViteDevServer } from "vite";
import { calendarDate, dayFormatter } from "../../src/client/core/dates.ts";
import type { CourseMeta } from "../../src/shared/course.ts";
import { courseProblems, coursePaths, defaultCourseId, loadCourse, type Course } from "../lib/course.ts";

const virtualCourse = "virtual:course";
const resolvedVirtualCourse = `\0${virtualCourse}`;

const servedFiles = (course: Course) => ({
  "/questions.json": course.bankJson,
  "/variants_patch.json": course.variantsJson
});

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The `{{course.*}}` texts in index.html: the header before the bank loads, and on the bank-load-error screen. */
const htmlPlaceholders = (meta: CourseMeta) =>
  new Map([
    ["title", meta.title],
    // main.js writes the same caption once the bank is configured.
    [
      "examCaption",
      meta.examDate === null ? "Lecture and exam practice" : `Exam ${dayFormatter.format(calendarDate(meta.examDate))}`
    ]
  ]);

/** Netlify advertises byte ranges on every static file, including HEAD responses; Vite's static server only does so on GET. */
const acceptRanges: Connect.NextHandleFunction = (_request, response, next) => {
  response.setHeader("Accept-Ranges", "bytes");
  next();
};

/**
 * Serves a course: its public files at the site root, its bank and scenario variants as JSON, the bank bootstrap and
 * the course placeholders in index.html, and course.json as `virtual:course`.
 */
export function courseContent(id = defaultCourseId): Plugin {
  const paths = coursePaths(id);
  const watched = [paths.questions, paths.variants, paths.course];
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
      for (const file of watched) this.addWatchFile(file);
    },
    resolveId: source => (source === virtualCourse ? resolvedVirtualCourse : undefined),
    load(moduleId) {
      if (moduleId !== resolvedVirtualCourse) return;
      // In dev, a change to course.json invalidates this module.
      this.addWatchFile(paths.course);
      return `export default ${JSON.stringify(current().meta)};\n`;
    },
    transformIndexHtml: {
      order: "pre",
      handler: html => {
        const values = htmlPlaceholders(current().meta);
        return {
          html: html.replace(/\{\{course\.(\w+)\}\}/g, (placeholder, name: string) => {
            const value = values.get(name);
            if (value === undefined) throw new Error(`index.html: unknown placeholder ${placeholder}`);
            return escapeHtml(value);
          }),
          tags: [
            {
              tag: "script",
              attrs: { id: "questions", type: "application/json" },
              children: current().bootstrapJson,
              injectTo: "body"
            }
          ]
        };
      }
    },
    configureServer(server: ViteDevServer) {
      server.middlewares.use(acceptRanges);
      server.watcher.add(watched);
      server.watcher.on("change", file => {
        if (!watched.includes(file)) return;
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
