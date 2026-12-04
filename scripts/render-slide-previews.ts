// Renders the reference slide of each study question to <pdf_directory>/slide-previews/<deck>-<page>.webp.
// The output is byte-identical to the committed previews: PDFium (the WebAssembly build in @hyzyla/pdfium) draws
// the page as pypdfium2's PdfPage.render(scale, fill_color=white) did, and libwebp (@jsquash/webp) encodes it as
// Pillow's save(quality=83, method=5) did. Upgrading either package can change every preview.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { PDFiumModule } from "@hyzyla/pdfium";
import createWebPModule from "@jsquash/webp/codec/enc/webp_enc.js";
import { defaultOptions, type EncodeOptions } from "@jsquash/webp/meta.js";
import type { Question } from "../src/client/core/types.ts";
import {
  array,
  decodeJson,
  formatDecodeError,
  integer,
  nullable,
  object,
  optional,
  record,
  text
} from "../src/shared/decode.ts";

const usage = `usage: node scripts/render-slide-previews.ts [--course <course.json>] <bank> <pdf_directory>

Render the reference slide for each study question.
  bank           the question bank, e.g. content/courses/<course>/questions.json
  pdf_directory  the folder that holds slides/; the previews go to its slide-previews/
  --course       course.json holding sourceFiles.slides (defaults to course.json beside bank)`;

/** The largest preview that fits; the page keeps its aspect ratio. */
const maxWidth = 1440;
const maxHeight = 1050;
const webpOptions: EncodeOptions = { ...defaultOptions, quality: 83, method: 5 };
const FPDFBitmap_BGR = 2;
const FPDF_ANNOT = 0x01;
const opaqueWhite = 0xffffffff;

type SlideQuestion = Pick<
  Question,
  "lecture" | "page" | "slideLecture" | "slideSourceLecture" | "slideSourcePage" | "additionalSlideSources"
>;
interface SlideBank {
  sourceFiles: { slides: Readonly<Record<string, string>> };
  questions: readonly SlideQuestion[];
}
/** The wasm also exports FPDF_InitLibrary, which the package's type leaves out. */
type Pdfium = Awaited<ReturnType<typeof PDFiumModule>> & { _FPDF_InitLibrary: () => void };
interface WebPEncoder {
  encode: (rgba: Uint8Array, width: number, height: number, options: EncodeOptions) => Uint8Array | null;
}
type WebPModuleFactory = (options: { noInitialRun: boolean; wasmBinary: Uint8Array }) => Promise<WebPEncoder>;
interface Tools {
  pdfium: Pdfium;
  encoder: WebPEncoder;
}
interface Deck {
  pdfium: Pdfium;
  file: string;
  document: number;
  /** The PDF bytes in wasm memory; PDFium reads them until the document closes. */
  bytes: number;
}
interface Image {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** The explanation slide, else the prompt slide, else the first additional slide. */
function reference(question: SlideQuestion): [lecture: number, page: number] | null {
  const lecture = question.slideLecture ?? question.lecture;
  if (question.page) return [lecture, question.page];
  if (question.slideSourcePage) return [question.slideSourceLecture ?? lecture, question.slideSourcePage];
  const [additional] = question.additionalSlideSources ?? [];
  return additional ? [additional.lecture, additional.page] : null;
}

/** Slide deck path (as in the bank's sourceFiles.slides) → the pages to render. */
function selectPages(bank: SlideBank): Map<string, Set<number>> {
  const pages = new Map<string, Set<number>>();
  for (const question of bank.questions) {
    const source = reference(question);
    if (!source) continue;
    const [lecture, page] = source;
    const file = bank.sourceFiles.slides[String(lecture)];
    if (file === undefined) throw new Error(`No slide deck for lecture ${String(lecture)}`);
    if (!/^slides\/[A-Za-z0-9_-]+\.pdf$/.test(file)) throw new Error(`Invalid slide deck path: ${file}`);
    pages.set(file, (pages.get(file) ?? new Set()).add(page));
  }
  return pages;
}

const decodeSlideSource = object({ lecture: integer, page: integer, title: optional(text) });
const decodeSlideQuestion = object({
  lecture: integer,
  page: nullable(integer),
  slideLecture: optional(integer),
  slideSourceLecture: optional(integer),
  slideSourcePage: optional(nullable(integer)),
  additionalSlideSources: optional(array(decodeSlideSource))
});
const decodeSlideBank = object({
  sourceFiles: optional(object({ slides: record(text) })),
  questions: array(decodeSlideQuestion)
});
const decodeCourseSlides = object({
  sourceFiles: object({ slides: record(text) })
});

function loadSlideBank(bankFile: string, courseFile: string | undefined): SlideBank {
  const decoded = decodeJson(readFileSync(bankFile, "utf8"), decodeSlideBank);
  if (!decoded.ok) throw new Error(`${bankFile}: ${formatDecodeError(decoded.error)}`);
  const metaPath = courseFile ?? path.join(path.dirname(bankFile), "course.json");
  if (courseFile !== undefined || existsSync(metaPath)) {
    const course = decodeJson(readFileSync(metaPath, "utf8"), decodeCourseSlides);
    if (!course.ok) throw new Error(`${metaPath}: ${formatDecodeError(course.error)}`);
    return { sourceFiles: course.value.sourceFiles, questions: decoded.value.questions };
  }
  if (!decoded.value.sourceFiles) throw new Error(`${bankFile}: missing sourceFiles and no sibling course.json`);
  return { sourceFiles: decoded.value.sourceFiles, questions: decoded.value.questions };
}

function isPdfium(value: Awaited<ReturnType<typeof PDFiumModule>>): value is Pdfium {
  return "_FPDF_InitLibrary" in value && typeof value._FPDF_InitLibrary === "function";
}

function isWebPModuleFactory(value: unknown): value is WebPModuleFactory {
  return typeof value === "function";
}

async function loadTools(): Promise<Tools> {
  const loaded = await PDFiumModule({});
  if (!isPdfium(loaded)) throw new Error("PDFium module is missing _FPDF_InitLibrary");
  loaded._FPDF_InitLibrary();
  const wasmBinary = readFileSync(new URL(import.meta.resolve("@jsquash/webp/codec/enc/webp_enc.wasm")));
  if (!isWebPModuleFactory(createWebPModule)) throw new Error("WebP encoder module is not callable");
  const encoder = await createWebPModule({ noInitialRun: true, wasmBinary });
  return { pdfium: loaded, encoder };
}

function openDeck(pdfium: Pdfium, pdfDirectory: string, file: string): Deck {
  const content = readFileSync(path.join(pdfDirectory, file));
  const bytes = pdfium.wasmExports.malloc(content.length);
  pdfium.HEAPU8.set(content, bytes);
  const document = pdfium._FPDF_LoadMemDocument(bytes, content.length, 0);
  if (!document) {
    pdfium.wasmExports.free(bytes);
    throw new Error(`${file}: PDFium cannot open it (error ${String(pdfium._FPDF_GetLastError())})`);
  }
  return { pdfium, file, document, bytes };
}

function closeDeck({ pdfium, document, bytes }: Deck) {
  pdfium._FPDF_CloseDocument(document);
  pdfium.wasmExports.free(bytes);
}

function bgrToRgba(bgr: Uint8Array): Uint8Array {
  const source = new DataView(bgr.buffer, bgr.byteOffset, bgr.byteLength);
  const rgba = new Uint8Array((bgr.length / 3) * 4);
  for (let from = 0, to = 0; from < bgr.length; from += 3, to += 4) {
    rgba[to] = source.getUint8(from + 2);
    rgba[to + 1] = source.getUint8(from + 1);
    rgba[to + 2] = source.getUint8(from);
    rgba[to + 3] = 255;
  }
  return rgba;
}

/** A packed BGR bitmap filled white, with the page and its annotations drawn on it. */
function rasterize(pdfium: Pdfium, page: number, width: number, height: number): Uint8Array {
  const stride = width * 3;
  const pixels = pdfium.wasmExports.malloc(stride * height);
  const bitmap = pdfium._FPDFBitmap_CreateEx(width, height, FPDFBitmap_BGR, pixels, stride);
  try {
    pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, opaqueWhite);
    pdfium._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, FPDF_ANNOT);
    return bgrToRgba(pdfium.HEAPU8.subarray(pixels, pixels + stride * height));
  } finally {
    pdfium._FPDFBitmap_Destroy(bitmap);
    pdfium.wasmExports.free(pixels);
  }
}

/** Scales the page to fit maxWidth × maxHeight and rounds its pixel size up, as pypdfium2 did. */
function renderPage({ pdfium, file, document }: Deck, pageNumber: number): Image {
  const page = pdfium._FPDF_LoadPage(document, pageNumber - 1);
  if (!page) throw new Error(`${file}: PDFium cannot load page ${String(pageNumber)}`);
  try {
    const pageWidth = pdfium._FPDF_GetPageWidth(page);
    const pageHeight = pdfium._FPDF_GetPageHeight(page);
    const scale = Math.min(maxWidth / pageWidth, maxHeight / pageHeight);
    const width = Math.ceil(pageWidth * scale);
    const height = Math.ceil(pageHeight * scale);
    return { width, height, rgba: rasterize(pdfium, page, width, height) };
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
}

function encodeWebP(encoder: WebPEncoder, { width, height, rgba }: Image): Uint8Array {
  const webp = encoder.encode(rgba, width, height, webpOptions);
  if (!webp) throw new Error("libwebp cannot encode the slide");
  return webp;
}

function renderDeck(tools: Tools, deck: Deck, pages: ReadonlySet<number>, output: string): number {
  const count = tools.pdfium._FPDF_GetPageCount(deck.document);
  const stem = path.basename(deck.file, ".pdf");
  for (const pageNumber of [...pages].sort((a, b) => a - b)) {
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > count)
      throw new Error(`${deck.file} has no page ${String(pageNumber)}`);
    const webp = encodeWebP(tools.encoder, renderPage(deck, pageNumber));
    writeFileSync(path.join(output, `${stem}-${String(pageNumber)}.webp`), webp);
  }
  return pages.size;
}

async function render(bank: SlideBank, pdfDirectory: string): Promise<number> {
  const pages = selectPages(bank);
  const output = path.join(pdfDirectory, "slide-previews");
  mkdirSync(output, { recursive: true });
  const tools = await loadTools();
  let written = 0;
  for (const [file, selected] of [...pages].sort(([a], [b]) => a.localeCompare(b))) {
    const deck = openDeck(tools.pdfium, pdfDirectory, file);
    try {
      written += renderDeck(tools, deck, selected, output);
    } finally {
      closeDeck(deck);
    }
  }
  return written;
}

const { values, positionals } = parseArgs({
  options: {
    help: { type: "boolean", short: "h" },
    course: { type: "string" }
  },
  allowPositionals: true
});
const [bankFile, pdfDirectory] = positionals;
if (values.help) {
  console.log(usage);
} else if (bankFile === undefined || pdfDirectory === undefined || positionals.length > 2) {
  console.error(usage);
  process.exitCode = 2;
} else {
  const slideBank = loadSlideBank(bankFile, values.course);
  console.log(`Rendered ${String(await render(slideBank, pdfDirectory))} slide previews.`);
}
