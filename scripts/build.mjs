import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const netlify = args[0] === "--netlify";
if (netlify) args.shift();
let moveToOrigin = "";
if (args[0] === "--move-to") {
  const target = new URL(args.splice(0, 2)[1]);
  if (netlify || target.protocol !== "https:" || target.href !== target.origin + "/") {
    throw new Error("The old site can only hand off to an HTTPS origin.");
  }
  moveToOrigin = target.origin;
}
const patchArgument = args.indexOf("--variants-patch");
const patchPath = patchArgument < 0
  ? path.join(root, "variants_patch.json")
  : path.resolve(args.splice(patchArgument, 2)[1] || "");
const variantsJson = patchArgument >= 0 || existsSync(patchPath)
  ? JSON.stringify(JSON.parse(readFileSync(patchPath, "utf8")))
  : null;
const [flag, pdfDirectory, ...extra] = args;
if (extra.length || (flag !== undefined && (flag !== "--source-pdfs" || !pdfDirectory))) {
  throw new Error("Usage: node scripts/build.mjs [--netlify | --move-to <HTTPS origin>] [--source-pdfs <study directory>] [--variants-patch <file>]");
}

const sourceHtml = readFileSync(path.join(root, "app.html"), "utf8");
const embeddedBankPattern = /(<script id="questions" type="application\/json">)([\s\S]*?)(<\/script>)/;
const embeddedBank = sourceHtml.match(embeddedBankPattern);
if (!embeddedBank) throw new Error("The study app does not contain its question bank.");
const { figureFallbacks = {}, ...bank } = JSON.parse(embeddedBank[2]);
const bankJson = JSON.stringify(bank);
const bootstrapBankJson = JSON.stringify({ ...bank, questions: [] }).replaceAll("<", "\\u003c");
const hostingAttributes = 'data-progress-sync="enabled"' +
  (moveToOrigin ? ` data-move-to-origin="${moveToOrigin}"` : "") +
  (variantsJson ? " data-scenario-variants" : "");
const html = sourceHtml
  .replace(/<html(?=[\s>])/, `<html ${hostingAttributes}`)
  .replace(embeddedBankPattern, (_match, open, _json, close) => `${open}${bootstrapBankJson}${close}`);

const figures = {};
for (const { path: filename, data } of Object.values(figureFallbacks)) {
  const mime = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(data);
  if (!/^assets\/[A-Za-z0-9._-]+\.(?:png|jpe?g|webp)$/.test(filename) || !mime) {
    throw new Error(`Invalid bundled figure ${filename}`);
  }
  figures[`/${filename}`] = { type: mime[1], data: mime[2] };
}
for (const question of bank.questions) {
  if (question.figure && !Object.hasOwn(figures, `/${question.figure}`)) {
    throw new Error(`Missing bundled figure ${question.figure}`);
  }
}

const pdfPaths = [];
const previewPaths = [];
if (pdfDirectory) {
  for (const group of ["slides", "papers"]) {
    for (const filename of Object.values(bank.sourceFiles[group])) {
      if (!new RegExp(`^${group}/[A-Za-z0-9_-]+\\.pdf$`).test(filename) ||
          !lstatSync(path.resolve(pdfDirectory, filename)).isFile()) {
        throw new Error(`Invalid course PDF ${filename}`);
      }
      pdfPaths.push(filename);
    }
  }
  const previewDirectory = path.resolve(pdfDirectory, "slide-previews");
  if (existsSync(previewDirectory)) {
    for (const entry of readdirSync(previewDirectory, { withFileTypes: true })) {
      if (entry.isFile() && /^[A-Za-z0-9_-]+-\d+\.webp$/.test(entry.name)) {
        previewPaths.push(`slide-previews/${entry.name}`);
      }
    }
  }
}
const staticPaths = [...pdfPaths, ...previewPaths];

const hosting = path.join(root, ".openai/hosting.json");
const manifest = JSON.parse(readFileSync(hosting, "utf8"));
if (!manifest.project_id || manifest.d1 !== "DB" || manifest.static != null) {
  throw new Error("The Worker requires a Sites project id and the DB binding.");
}
const worker = readFileSync(path.join(root, "worker/index.js"), "utf8");
const workerArguments = [html, bankJson, figures, staticPaths.map(filename => `/${filename}`), variantsJson];
const entrypoint = `${worker}\nexport default createWorker(${workerArguments.map(value => JSON.stringify(value)).join(", ")});\n`;

const dist = path.join(root, "dist");
const assets = path.join(dist, "client");
rmSync(dist, { recursive: true, force: true });
mkdirSync(path.join(assets, "assets"), { recursive: true });
mkdirSync(path.join(dist, "server"), { recursive: true });
mkdirSync(path.join(dist, ".openai"), { recursive: true });
writeFileSync(path.join(dist, "server/index.js"), entrypoint);
writeFileSync(path.join(assets, "questions.json"), bankJson);
if (variantsJson) writeFileSync(path.join(assets, "variants_patch.json"), variantsJson);
if (netlify) writeFileSync(path.join(assets, "index.html"), html);
cpSync(hosting, path.join(dist, ".openai/hosting.json"));
cpSync(path.join(root, "drizzle"), path.join(dist, ".openai/drizzle"), { recursive: true });

for (const [route, figure] of Object.entries(figures)) {
  writeFileSync(path.join(assets, route.slice(1)), Buffer.from(figure.data, "base64"));
}
for (const filename of staticPaths) {
  const destination = path.join(assets, filename);
  mkdirSync(path.dirname(destination), { recursive: true });
  cpSync(path.resolve(pdfDirectory, filename), destination);
}

console.log(`Built Worker, ${bank.questions.length} questions, ${Object.keys(figures).length} figures, ${pdfPaths.length} course PDFs, and ${previewPaths.length} slide previews.`);
