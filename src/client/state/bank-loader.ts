// Where the question bank comes from: an imported bank in localStorage, the served questions.json, or the copy
// embedded in index.html. Every bank goes through the single decoding path below.
import { err, invalid, ok, parseJson, type Result } from "../../shared/decode.ts";
import { noVariants, type BankSource } from "../core/bank.ts";
import { decodeBank, decodeVariants, withCompatibleEmbeddedFigures, type Variants } from "../core/bank-schema.ts";
import type { Bank } from "../core/types.ts";
import type { Http, KeyValueStore } from "./ports.ts";
import type { StorageKeys } from "./storage-keys.ts";

/** Why the app fell back to another bank; the UI words it. */
export type BankProblem =
  | { readonly kind: "saved-bank-invalid"; readonly message: string }
  | { readonly kind: "served-bank-unavailable" }
  | { readonly kind: "served-bank-failed"; readonly message: string };

export interface InitialBank extends BankSource {
  readonly problem: BankProblem | null;
  /** Why the scenario samples are missing, when they failed to load; the bank works without them. */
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
  /** The course's bank and its scenario samples: served if that worked, else embedded. */
  defaults(): BankSource;
  /** Whether the served bank has replaced the embedded copy. */
  servedDefault(): boolean;
  /** An imported bank as text (a file, or another tab's stored copy). */
  decodeCustomBank(text: string): Result<Bank>;
  /** The imported bank stored by any tab; null when there is none or it does not decode. */
  storedCustomBank(): Bank | null;
  /** false when storage refused it; the bank stays in use in this tab. */
  saveCustomBank(bank: Bank): boolean;
  removeCustomBank(): void;
}

type FetchProblem = { readonly kind: "unavailable" } | { readonly kind: "failed"; readonly message: string };
type Defaults = { readonly bank: Bank; readonly variants: Variants };

function decodeCustomBank(text: string, embedded: Bank): Result<Bank> {
  const parsed = parseJson(text);
  return parsed.ok ? decodeBank(withCompatibleEmbeddedFigures(parsed.value, embedded)) : parsed;
}

function readCustomBank({ local, keys, embedded }: BankLoaderDeps): Result<Bank | null> {
  const stored = local.read(keys.customBank);
  if (!stored.ok) return invalid(stored.error.message);
  return stored.value ? decodeCustomBank(stored.value, embedded) : ok(null);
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
  const bank = decodeBank(withCompatibleEmbeddedFigures(served.value, deps.embedded));
  return bank.ok ? bank : err({ kind: "served-bank-failed", message: bank.error.message });
}

/** The samples apply only to the bank the app was built with. */
async function loadVariants(
  patch: Promise<Result<unknown, FetchProblem>>,
  bank: Bank,
  embedded: Bank
): Promise<Result<Variants, string>> {
  const samples = await patch;
  if (!samples.ok)
    return err(samples.error.kind === "failed" ? samples.error.message : "variants_patch.json unavailable");
  if (bank.revision !== embedded.revision) return ok(noVariants);
  const variants = decodeVariants(samples.value, bank);
  return variants.ok ? variants : err(variants.error.message);
}

/** The served bank and its samples, or the embedded bank when the served one is unavailable. */
async function loadDefaults(deps: BankLoaderDeps, current: Defaults) {
  // Both requests start at once.
  const patch = fetchJson(deps, "variants_patch.json");
  const served = await loadServedBank(deps);
  const bank = served.ok ? served.value : current.bank;
  const variants = await loadVariants(patch, bank, deps.embedded);
  return {
    defaults: { bank, variants: variants.ok ? variants.value : noVariants },
    problem: served.ok ? null : served.error,
    variantsProblem: variants.ok ? null : variants.error
  };
}

export function createBankLoader(deps: BankLoaderDeps): BankLoader {
  let defaults: Defaults = { bank: deps.embedded, variants: noVariants };
  return {
    async loadInitial() {
      const saved = readCustomBank(deps);
      if (saved.ok && saved.value)
        return { bank: saved.value, custom: true, variants: noVariants, problem: null, variantsProblem: null };
      const loaded = await loadDefaults(deps, defaults);
      defaults = loaded.defaults;
      const savedProblem: BankProblem | null = saved.ok
        ? null
        : { kind: "saved-bank-invalid", message: saved.error.message };
      return {
        ...defaults,
        custom: false,
        problem: loaded.problem ?? savedProblem,
        variantsProblem: loaded.variantsProblem
      };
    },
    defaults: () => ({ ...defaults, custom: false }),
    servedDefault: () => defaults.bank !== deps.embedded,
    decodeCustomBank: text => decodeCustomBank(text, deps.embedded),
    storedCustomBank() {
      const stored = readCustomBank(deps);
      return stored.ok ? stored.value : null;
    },
    saveCustomBank: bank => deps.local.write(deps.keys.customBank, JSON.stringify(bank)).ok,
    removeCustomBank() {
      // Storage that refuses this cannot be read either, so the reload that follows shows the default bank.
      deps.local.remove(deps.keys.customBank);
    }
  };
}
