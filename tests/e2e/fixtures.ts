import { readFile } from "node:fs/promises";
import {
  test as base,
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Download,
  type Locator,
  type Page,
  type Request
} from "@playwright/test";
import { baseUrl } from "./base-url.ts";

export { expect };
export type { Page, Request } from "@playwright/test";

export const ORIGIN = new URL(baseUrl).origin;
/** Tuesday 1 December 2026, 10:00 in Berlin: ten days before the exam on 11 December 2026. */
export const NOW = new Date("2026-12-01T10:00:00+01:00");
const RANDOM_SEED = 20_261_201;

export const KEYS = {
  tour: "tum-entrepreneurship-quick-tour-v2",
  device: "tum-entrepreneurship-device-sync-v1",
  sources: "tum-entrepreneurship-show-sources-v1",
  slidePreview: "tum-entrepreneurship-slide-preview-v1",
  shortcuts: "tum-entrepreneurship-study-shortcuts-v1",
  chartView: "tum-entrepreneurship-chart-view-v1",
  sidebar: "tum-entrepreneurship-sidebar-v1",
  profilePrefix: "tum-entrepreneurship-study-profile-v2/",
  customBankPrefix: "tum-entrepreneurship-custom-bank-v2/"
} as const;

export type Mode = "practice" | "parked" | "history" | "settings";

export interface Question {
  id: string;
  lecture: number;
  kind: "original" | "generated" | "lecture";
  stem: string;
  options: string[];
  answer: number | null;
  explanation: string;
  page: number | null;
  paper?: string;
  number?: number | string;
  selfAssess?: boolean;
  ungraded?: boolean;
  disputed?: boolean;
}

export interface Bank {
  id: string;
  title: string;
  revision?: string;
  questions: Question[];
  sourceFiles: { slides: Record<string, string>; papers: Record<string, string> };
}

export interface Sample {
  id: string;
  stem: string;
  options: string[];
  answer: number;
  explanation: string;
}

/** One rendered version of a question: the canonical wording (sample 1) or a scenario sample (2 or 3). */
export interface Card {
  id: string;
  sample: number;
  stem: string;
  options: string[];
  answer: number | null;
  explanation: string;
  question: Question;
}

export interface StudyData {
  bank: Bank;
  variants: Record<string, Sample[]>;
  cards: Card[];
}

export interface StoredProgress {
  records?: Record<string, unknown>;
  questionSignatures?: Record<string, string>;
  reviewSettings?: { mode: string; days: number; retry: boolean };
  sampling?: { enabled: boolean };
  examSamples?: { enabled: boolean };
}

export interface ServerProgress {
  revision: number;
  records: Record<string, { signature: string; record: Record<string, unknown> }>;
}

/** Fail clearly when a test fixture value expected to exist is missing. */
export function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`${label} was not available`);
  return value;
}

let studyDataPromise: Promise<StudyData> | undefined;

/** The served question bank and scenario samples, fetched once per worker. */
export function studyData(): Promise<StudyData> {
  studyDataPromise ??= (async () => {
    const load = async <T>(path: string): Promise<T> => {
      const response = await fetch(new URL(path, baseUrl));
      if (!response.ok) throw new Error(`${path} returned HTTP ${String(response.status)}`);
      return (await response.json()) as T;
    };
    const [bank, variants] = await Promise.all([
      load<Bank>("/questions.json"),
      load<Record<string, Sample[]>>("/variants_patch.json")
    ]);
    const cards = bank.questions.flatMap((question): Card[] => [
      { ...question, sample: 1, question },
      ...(variants[question.id] ?? []).map((sample, index) => ({
        id: question.id,
        sample: index + 2,
        stem: sample.stem,
        options: sample.options,
        answer: sample.answer,
        explanation: sample.explanation,
        question
      }))
    ]);
    return { bank, variants, cards };
  })();
  return studyDataPromise;
}

export const encodeStorageId = (id: string) =>
  Array.from({ length: id.length }, (_, index) => id.charCodeAt(index).toString(16).padStart(4, "0")).join("");

/** Fixed clock, seeded Math.random and (optionally) a dismissed quick tour, before any page script runs. */
export async function prepareContext(context: BrowserContext, { tourSeen = true } = {}) {
  // `install` keeps timers running and lets time flow from NOW, so the debounced sync still fires.
  await context.clock.install({ time: NOW });
  await context.addInitScript(seed => {
    let state = seed >>> 0;
    Math.random = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
    };
  }, RANDOM_SEED);
  if (tourSeen) {
    await context.addInitScript(key => {
      try {
        localStorage.setItem(key, "seen");
      } catch (error) {
        // about:blank has no storage.
        if (!(error instanceof DOMException)) throw error;
      }
    }, KEYS.tour);
  }
}

export const test = base.extend<{ tourSeen: boolean }>({
  tourSeen: [true, { option: true }],
  context: async ({ context, tourSeen }, use) => {
    await prepareContext(context, { tourSeen });
    await use(context);
  }
});

export const isProgressCall = (url: string) => new URL(url).pathname === "/api/progress";

async function waitUntilSynced(page: Page, navigate: () => Promise<unknown>) {
  const firstSync = page.waitForResponse(
    response => isProgressCall(response.url()) && response.request().method() === "GET"
  );
  await navigate();
  await firstSync;
  await expect(page.locator("#copy-resume")).toBeVisible();
  await expect(page.locator("#sync-status")).toHaveText("Progress synced.");
}

/** Navigate and wait until the bank is rendered and the first progress sync finished. */
export const openApp = (page: Page, url = "/") => waitUntilSynced(page, () => page.goto(url));
export const reloadApp = (page: Page) => waitUntilSynced(page, () => page.reload());
/** Run an action that reloads the page (restore bank, start fresh) and wait for the new page to settle. */
export const reloadedBy = (page: Page, action: () => Promise<unknown>) =>
  waitUntilSynced(page, () => Promise.all([page.waitForEvent("load"), action()]));

export async function openInNewBrowser(browser: Browser, url = "/") {
  const context = await browser.newContext();
  await prepareContext(context);
  const page = await context.newPage();
  await openApp(page, url);
  return { context, page };
}

export async function switchMode(page: Page, mode: Mode) {
  const button = page.locator(`[data-mode="${mode}"]`);
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** The filter panel starts collapsed on narrow screens, so open it like a user would. */
export async function setFilter(page: Page, filter: "lecture" | "origin" | "paper", value: string) {
  if (!(await page.locator("#filter-panel").evaluate(panel => (panel as HTMLDetailsElement).open))) {
    await page.locator("#filter-summary").click();
  }
  await page.locator(`#${filter}-filter`).selectOption(value);
}

/** Settings view with the "Progress and devices" panel open, reached through the header "Devices" link. */
export async function openDevices(page: Page) {
  await page.locator("#progress-link").click();
  await expect(page.locator("#settings-view")).toBeVisible();
  await expect(page.locator("#progress-tools")).toHaveJSProperty("open", true);
}

const paperNames: Record<string, string> = {
  W22: "Winter 2022/23",
  S23: "Summer 2023",
  W23: "Winter 2023/24",
  S24: "Summer 2024",
  W24: "Winter 2024/25",
  S25: "Summer 2025"
};

/** Identify the displayed card from its stem and rendered `data-answer` options. */
export async function currentCard(page: Page): Promise<Card> {
  await expect(page.locator("#question-view")).toBeVisible();
  await expect(page.locator("#question-title")).not.toBeEmpty();
  const shown = await page.evaluate(() => ({
    stem: document.getElementById("question-title")?.textContent ?? "",
    origin: document.getElementById("origin")?.textContent ?? "",
    options: [...document.querySelectorAll<HTMLElement>("#choices button[data-answer]")].map(button => ({
      index: Number(button.dataset.answer),
      text: button.querySelector(".choice-text")?.textContent ?? ""
    }))
  }));
  const { cards } = await studyData();
  let matches = cards.filter(
    card =>
      card.stem === shown.stem &&
      // Only free-response cards render without choice buttons.
      shown.options.length === card.options.length &&
      shown.options.every(({ index, text }) => card.options[index] === text)
  );
  if (new Set(matches.map(card => card.id)).size > 1) {
    matches = matches.filter(
      ({ question }) =>
        question.kind !== "original" ||
        (shown.origin.includes(paperNames[question.paper ?? ""] ?? String(question.paper)) &&
          shown.origin.endsWith(`Q${String(question.number)}`))
    );
  }
  const [card] = matches;
  if (!card || new Set(matches.map(match => match.answer)).size > 1) {
    throw new Error(`Cannot identify the displayed card "${shown.stem}" (${String(matches.length)} candidates)`);
  }
  return card;
}

/** Answer the displayed multiple-choice card by clicking the right or a wrong option. */
export async function answer(page: Page, outcome: "correct" | "incorrect" = "correct") {
  const card = await currentCard(page);
  if (card.answer === null || !card.options.length) throw new Error(`${card.id} has no graded options`);
  const index = outcome === "correct" ? card.answer : card.options.findIndex((_, option) => option !== card.answer);
  await choice(page, index).click();
  await expect(page.locator("#feedback")).toBeVisible();
  return card;
}

export const choice = (page: Page, index: number) => page.locator(`#choices button[data-answer="${String(index)}"]`);

export async function nextQuestion(page: Page) {
  await page.locator("#next-question").click();
  await expect(page.locator("#feedback")).toBeHidden();
}

/** Work through the queue (answering correctly / "I knew it") until a card matches. */
export async function advanceUntil(page: Page, wanted: (card: Card) => boolean, limit = 30) {
  for (let step = 0; step < limit; step += 1) {
    const card = await currentCard(page);
    if (wanted(card)) return card;
    if (card.options.length) {
      await choice(page, card.answer ?? 0).click();
    } else {
      await page.locator("#reveal-response").click();
      const knewIt = page.locator('[data-self-rating="easy"]');
      if (await knewIt.isVisible()) {
        await knewIt.click();
        continue;
      }
    }
    await nextQuestion(page);
  }
  throw new Error(`No matching card within ${String(limit)} cards`);
}

/** Original option indices in the order the choice buttons are displayed; read it before answering. */
export const displayedOrder = (page: Page) =>
  page
    .locator("#choices button[data-answer]")
    .evaluateAll(buttons => buttons.map(button => Number((button as HTMLElement).dataset.answer)));

/** Explanations that name answer letters without "Option", and the wording the app shows for each phrase. */
const letterPhrases: Record<string, [string, (position: (letter: string) => number) => string][]> = {
  "W23-24": [
    ["novelty in C", at => `novelty in option ${String(at("C"))}`],
    ["B captures the three activities", at => `Option ${String(at("B"))} captures the three activities`]
  ],
  "S25-1": [["Both B and C", at => `Both options ${String(at("B"))} and ${String(at("C"))}`]]
};

/**
 * The shown explanation. References to answer letters ("Option B") are shown as the 1-based positions of the
 * shuffled options, so a card with such references needs the `order` read with `displayedOrder` before answering.
 */
export async function expectExplanation(page: Page, card: Card, order?: number[]) {
  const phrases = (letterPhrases[card.id] ?? []).filter(([phrase]) => card.explanation.includes(phrase));
  if (!/\b[Oo]ptions? [A-E]\b/.test(card.explanation) && !phrases.length) {
    await expect(page.locator("#explanation")).toHaveText(card.explanation);
    return;
  }
  if (!order) throw new Error(`${card.id} refers to answer letters; pass the displayed option order`);
  const position = (letter: string) => order.indexOf(letter.charCodeAt(0) - 65) + 1;
  let expected = card.explanation.replace(
    /(\b[Oo]ptions? )([A-E])(?: (and|or) ([A-E]))?\b/g,
    (text, label: string, first: string, join: string | undefined, second: string | undefined) =>
      !position(first) || (second && !position(second))
        ? text
        : `${label}${String(position(first))}${second ? ` ${String(join)} ${String(position(second))}` : ""}`
  );
  for (const [phrase, shown] of phrases) expected = expected.replace(phrase, shown(position));
  await expect(page.locator("#explanation")).toHaveText(expected);
}

/** The device key this browser stores; fails when there is none. */
export const deviceKey = async (page: Page) =>
  requireValue(await page.evaluate(key => localStorage.getItem(key), KEYS.device), "stored device key");

export async function progressKey(page: Page, bankId?: string) {
  const id = bankId ?? (await studyData()).bank.id;
  return `${KEYS.profilePrefix}${await deviceKey(page)}/${encodeStorageId(id)}`;
}

/** Progress as this browser stored it under `tum-entrepreneurship-study-profile-v2/<device key>/<bank>`. */
export async function savedProgress(page: Page, suffix = "") {
  const key = (await progressKey(page)) + suffix;
  return page.evaluate((storageKey): StoredProgress | null => {
    const stored = localStorage.getItem(storageKey);
    if (stored === null) return null;
    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Stored progress was not a JSON object");
    }
    return parsed;
  }, key);
}

/** Web Locks are granted in request order, so once this request is granted every progress save queued before it ran. */
export async function progressSavesSettled(page: Page) {
  await page.evaluate(name => navigator.locks.request(name, () => undefined), await progressKey(page));
}

export const localStorageKeys = (page: Page) => page.evaluate(() => Object.keys(localStorage).sort());

/** What the progress API holds for a device key. */
export async function serverProgress(request: APIRequestContext, key: string): Promise<ServerProgress> {
  const { bank } = await studyData();
  const response = await request.get("/api/progress", {
    params: {
      bank: bank.id,
      generation: "2",
      bankRevision: requireValue(bank.revision, "bank revision"),
      progressVersion: "6"
    },
    headers: { Authorization: `Bearer ${key}` }
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as ServerProgress;
}

export async function expectProgressRequest(request: Request, key: string, method: "GET" | "PUT") {
  const { bank } = await studyData();
  const url = new URL(request.url());
  expect(request.method()).toBe(method);
  expect(url.origin + url.pathname).toBe(`${ORIGIN}/api/progress`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    bank: bank.id,
    generation: "2",
    bankRevision: requireValue(bank.revision, "bank revision"),
    progressVersion: "6"
  });
  const headers = await request.allHeaders();
  expect(headers.authorization).toBe(`Bearer ${key}`);
  expect(headers["content-type"]).toBe("application/json");
}

/** Replace the clipboard before the page loads so copying is deterministic in every browser mode. */
export async function stubClipboard(page: Page, behaviour: "accept" | "reject") {
  await page.addInitScript(mode => {
    const clipboard = {
      writeText: (text: string): Promise<void> => {
        if (mode === "reject") return Promise.reject(new DOMException("Clipboard blocked", "NotAllowedError"));
        (window as unknown as { copiedText: string }).copiedText = text;
        return Promise.resolve();
      }
    };
    Object.defineProperty(Navigator.prototype, "clipboard", { configurable: true, get: () => clipboard });
  }, behaviour);
}

export const copiedText = (page: Page) =>
  page.evaluate(() => (window as unknown as { copiedText?: string }).copiedText ?? "");

export async function downloadJSON(page: Page, trigger: Locator) {
  const [download] = await Promise.all([page.waitForEvent("download"), trigger.click()]);
  return { download, json: JSON.parse(await readFile(await download.path(), "utf8")) as Record<string, unknown> };
}

export async function chooseFile(page: Page, trigger: Locator, file: Download | { name: string; json: unknown }) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), trigger.click()]);
  if ("json" in file) {
    await chooser.setFiles({
      name: file.name,
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(file.json))
    });
  } else {
    await chooser.setFiles(await file.path());
  }
}

/**
 * Pixel snapshot after images settle. Only genuinely volatile regions are masked:
 * the private resume link (random device key) and the live sync status.
 */
export async function expectSnapshot(page: Page, name: string, { fullPage = true, mask = [] as Locator[] } = {}) {
  await page.mouse.move(0, 0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        // `complete` is also true for a broken image, so a loaded one needs a decoded width.
        [...document.images].every(image => !image.checkVisibility() || (image.complete && image.naturalWidth > 0))
      )
    )
    .toBe(true);
  await expect(page).toHaveScreenshot(name, {
    fullPage,
    mask: [page.locator("#pair-url"), page.locator("#old-resume-link"), page.locator("#sync-status"), ...mask]
  });
}
