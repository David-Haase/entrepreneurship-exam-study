import type { Connect, Plugin, ViteDevServer } from "vite";
import { calendarDate, dayFormatter } from "../../src/client/core/dates.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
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

/** A value written inside a <script> string is raw text there, so HTML escaping would corrupt it; refuse anything unusual. */
function scriptStringSafe(text: string): string {
  if (!/^[\w-]+$/.test(text)) throw new Error(`index.html: "${text}" is not safe to place inside a script string`);
  return text;
}

/**
 * The `{{course.*}}` texts in index.html: the header before the bank loads, and on the bank-load-error screen,
 * plus the storage key of the theme preference for the script that applies it before the first paint.
 */
const htmlPlaceholders = (meta: CourseMeta) =>
  new Map([
    ["title", meta.title],
    ["themeStorageKey", scriptStringSafe(storageKeys(meta.id, "").preferences.theme)],
    // Layout writes the same caption once the bank is configured.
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

/** The course one plugin instance serves: where its files are, and the last copy that passed `courseProblems`. */
interface CourseSource {
  id: string;
  paths: ReturnType<typeof coursePaths>;
  watched: readonly string[];
  loaded?: Course;
}

/** Loads and checks the course; only a consistent course replaces the one being served. */
function reload(source: CourseSource): Course {
  const course = loadCourse(source.id);
  const problems = courseProblems(course, source.id);
  if (problems.length) throw new Error(`Course ${source.id} is inconsistent:\n${problems.join("\n")}`);
  source.loaded = course;
  return course;
}

const current = (source: CourseSource) => source.loaded ?? reload(source);

function renderIndexHtml(source: CourseSource, html: string) {
  const { meta, bootstrapJson } = current(source);
  const values = htmlPlaceholders(meta);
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
        children: bootstrapJson,
        injectTo: "body" as const
      }
    ]
  };
}

/** Serves the bank and its scenario variants on the dev server, as the build emits them. */
function serveCourseJson(source: CourseSource): Connect.NextHandleFunction {
  return (request, response, next) => {
    const route = request.url?.split("?")[0];
    const body = Object.entries(servedFiles(current(source))).find(([served]) => served === route)?.[1];
    if (body === undefined) {
      next();
      return;
    }
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(body);
  };
}

/** Keeps the dev server and the last good course up, and shows the problem in the terminal and the browser overlay. */
function reportBrokenCourse(server: ViteDevServer, error: unknown) {
  const failure = error instanceof Error ? error : new Error(String(error));
  server.config.logger.error(failure.message, { timestamp: true, error: failure });
  server.ws.send({ type: "error", err: { message: failure.message, stack: failure.stack ?? "" } });
}

/** After an edit to a course file: serve the new course to a reloaded page, or report why it is broken. */
function onCourseChange(server: ViteDevServer, source: CourseSource, file: string) {
  if (!source.watched.includes(file)) return;
  try {
    reload(source);
  } catch (error) {
    reportBrokenCourse(server, error);
    return;
  }
  for (const { moduleGraph } of Object.values(server.environments)) {
    const module = moduleGraph.getModuleById(resolvedVirtualCourse);
    if (module) moduleGraph.invalidateModule(module);
  }
  server.ws.send({ type: "full-reload" });
}

function configureDevServer(server: ViteDevServer, source: CourseSource) {
  server.middlewares.use(acceptRanges);
  server.watcher.add([...source.watched]);
  server.watcher.on("change", file => {
    onCourseChange(server, source, file);
  });
  server.middlewares.use(serveCourseJson(source));
}

/**
 * Serves a course: its public files at the site root, its bank and scenario variants as JSON, the bank bootstrap and
 * the course placeholders in index.html, and course.json as `virtual:course`.
 */
export function courseContent(id = defaultCourseId): Plugin {
  const paths = coursePaths(id);
  const source: CourseSource = { id, paths, watched: [paths.questions, paths.variants, paths.course] };
  return {
    name: "course-content",
    config: () => ({ publicDir: paths.publicDir }),
    buildStart() {
      reload(source);
      for (const file of source.watched) this.addWatchFile(file);
    },
    resolveId: moduleId => (moduleId === virtualCourse ? resolvedVirtualCourse : undefined),
    load(moduleId) {
      if (moduleId !== resolvedVirtualCourse) return;
      // Rebuilds `vite build --watch` on a change; the dev server invalidates the module in onCourseChange.
      this.addWatchFile(paths.course);
      return `export default ${JSON.stringify(current(source).meta)};\n`;
    },
    transformIndexHtml: { order: "pre", handler: html => renderIndexHtml(source, html) },
    configureServer(server) {
      configureDevServer(server, source);
    },
    configurePreviewServer(server) {
      server.middlewares.use(acceptRanges);
    },
    generateBundle() {
      for (const [route, body] of Object.entries(servedFiles(current(source)))) {
        this.emitFile({ type: "asset", fileName: route.slice(1), source: body });
      }
    }
  };
}
