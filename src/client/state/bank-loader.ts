import { err, ok, parseJson, type Result } from "../../shared/decode.ts";
import {
  noVariants,
  studyBankFor,
  studyScopeGroups,
  type BankIndex,
  type BankSource,
  type StudyScopeChoices,
  type StudyScopeSource
} from "../core/bank.ts";
import { decodeBank, decodeVariants, type Variants } from "../core/bank-schema.ts";
import type { Bank } from "../core/types.ts";
import type { Http, KeyValueStore } from "./ports.ts";
import type { StorageKeys } from "./storage-keys.ts";

export type BankProblem =
  | { readonly kind: "saved-bank-invalid"; readonly message: string }
  | { readonly kind: "saved-bank-unavailable"; readonly message: string }
  | { readonly kind: "served-bank-unavailable" }
  | { readonly kind: "served-bank-failed"; readonly message: string };

export interface InitialBank extends BankSource {
  readonly problem: BankProblem | null;
  readonly variantsProblem: string | null;
}

export interface BankLoaderDeps {
  readonly http: Http;
  readonly local: KeyValueStore;
  readonly keys: StorageKeys;
  readonly embedded: Bank;
  pageUrl(): string;
}

export interface BankLoader {
  loadInitial(): Promise<InitialBank>;
  defaults(): BankSource;
  servedDefault(): boolean;
  decodeCustomBank(text: string): Result<Bank>;
  storedCustomBank(): Bank | null;
  readUnreadableBankText(): string | null;
  saveCustomBank(bank: Bank): boolean;
  removeCustomBank(): boolean;
}

// Keep the same study index between renders so the controller can detect when its displayed card is stale.
export function createStudyBankReader(
  readBank: () => BankIndex | null,
  source: StudyScopeSource,
  readChoices: () => StudyScopeChoices
): () => BankIndex | null {
  let cached: { bank: BankIndex; choices: StudyScopeChoices; studyBank: BankIndex } | undefined;
  return () => {
    const bank = readBank();
    if (!bank) return null;
    const choices = readChoices();
    const previous = cached;
    if (previous?.bank === bank && studyScopeGroups.every(group => previous.choices[group] === choices[group])) {
      return previous.studyBank;
    }
    cached = { bank, choices, studyBank: studyBankFor(bank, source, choices) };
    return cached.studyBank;
  };
}

type FetchProblem = { readonly kind: "unavailable" } | { readonly kind: "failed"; readonly message: string };
type Defaults = { readonly bank: Bank; readonly variants: Variants };
type StoredBank =
  | { readonly kind: "absent" }
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "invalid"; readonly text: string; readonly message: string }
  | { readonly kind: "saved"; readonly bank: Bank };

function decodeCustomBank(text: string): Result<Bank> {
  const parsed = parseJson(text);
  return parsed.ok ? decodeBank(parsed.value) : parsed;
}

function readCustomBank({ local, keys }: BankLoaderDeps): StoredBank {
  const stored = local.read(keys.customBank);
  if (!stored.ok) return { kind: "unavailable", message: stored.error.message };
  if (stored.value === null) return { kind: "absent" };
  const decoded = decodeCustomBank(stored.value);
  return decoded.ok
    ? { kind: "saved", bank: decoded.value }
    : { kind: "invalid", text: stored.value, message: decoded.error.message };
}

async function fetchJson(deps: BankLoaderDeps, path: string): Promise<Result<unknown, FetchProblem>> {
  const sent = await deps.http.send(new URL(path, deps.pageUrl()).href);
  if (!sent.ok) return err({ kind: "failed", message: sent.error.message });
  if (!sent.value.ok) return err({ kind: "unavailable" });
  const body = await sent.value.json();
  return body.ok ? body : err({ kind: "failed", message: body.error.message });
}

async function loadServedBank(deps: BankLoaderDeps): Promise<Result<Bank, BankProblem>> {
  const served = await fetchJson(deps, "questions.json");
  if (!served.ok)
    return err(
      served.error.kind === "unavailable"
        ? { kind: "served-bank-unavailable" }
        : { kind: "served-bank-failed", message: served.error.message }
    );
  const bank = decodeBank(served.value);
  if (!bank.ok) return err({ kind: "served-bank-failed", message: bank.error.message });
  if (bank.value.id !== deps.embedded.id || bank.value.revision !== deps.embedded.revision) {
    return err({
      kind: "served-bank-failed",
      message: "The questions are from a different app release. Reload to try again."
    });
  }
  return bank;
}

async function loadVariants(
  patch: Promise<Result<unknown, FetchProblem>>,
  bank: Bank
): Promise<Result<Variants, string>> {
  const samples = await patch;
  if (!bank.questions.length) return ok(noVariants);
  if (!samples.ok)
    return err(samples.error.kind === "failed" ? samples.error.message : "variants_patch.json unavailable");
  const variants = decodeVariants(samples.value, bank);
  return variants.ok ? variants : err(variants.error.message);
}

async function loadDefaults(deps: BankLoaderDeps, current: Defaults) {
  const patch = fetchJson(deps, "variants_patch.json");
  const served = await loadServedBank(deps);
  const bank = served.ok ? served.value : current.bank;
  const variants = await loadVariants(patch, bank);
  return {
    defaults: { bank, variants: variants.ok ? variants.value : noVariants },
    problem: served.ok ? null : served.error,
    variantsProblem: variants.ok ? null : variants.error
  };
}

export function createBankLoader(deps: BankLoaderDeps): BankLoader {
  let defaults: Defaults = { bank: deps.embedded, variants: noVariants };
  let loadToken = 0;
  return {
    async loadInitial() {
      const token = ++loadToken;
      const saved = readCustomBank(deps);
      if (saved.kind === "saved")
        return { bank: saved.bank, custom: true, variants: noVariants, problem: null, variantsProblem: null };
      if (saved.kind === "invalid") {
        return {
          bank: deps.embedded,
          custom: false,
          variants: noVariants,
          problem: { kind: "saved-bank-invalid", message: saved.message },
          variantsProblem: null
        };
      }
      const loaded = await loadDefaults(deps, defaults);
      if (token === loadToken) defaults = loaded.defaults;
      const savedProblem: BankProblem | null =
        saved.kind === "unavailable" ? { kind: "saved-bank-unavailable", message: saved.message } : null;
      return {
        ...loaded.defaults,
        custom: false,
        problem: loaded.problem ?? savedProblem,
        variantsProblem: loaded.variantsProblem
      };
    },
    defaults: () => ({ ...defaults, custom: false }),
    servedDefault: () => defaults.bank !== deps.embedded,
    decodeCustomBank: text => decodeCustomBank(text),
    storedCustomBank() {
      const stored = readCustomBank(deps);
      return stored.kind === "saved" ? stored.bank : null;
    },
    readUnreadableBankText() {
      const stored = readCustomBank(deps);
      return stored.kind === "invalid" ? stored.text : null;
    },
    saveCustomBank: bank => deps.local.write(deps.keys.customBank, JSON.stringify(bank)).ok,
    removeCustomBank: () => deps.local.remove(deps.keys.customBank).ok
  };
}
