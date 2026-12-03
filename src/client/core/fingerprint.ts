// The bank fingerprint and storage ids: changing either resets revisions, signatures or browser storage keys.
import type { Question } from "./types.ts";

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    // Sorted by UTF-16 code units, matching Array.prototype.sort.
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** FNV-1a over the stable text: of a whole bank (its revision) or of `{ id, question }` (one question's signature). */
export function bankIdentity(bank: { readonly id: unknown; readonly question?: Question }): string {
  const source = stableStringify(bank);
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${String(bank.id).replace(/[^A-Za-z0-9_-]/g, "_")}-${(hash >>> 0).toString(16)}`;
}

export function encodeStorageId(id: string): string {
  const codeUnits = [];
  for (let index = 0; index < id.length; index += 1) {
    codeUnits.push(id.charCodeAt(index).toString(16).padStart(4, "0"));
  }
  return codeUnits.join("");
}

/** Maps each question id to its content signature, applying preserved aliases where configured. */
export function questionSignatures(
  questions: readonly Question[],
  aliases?: Readonly<Record<string, string>>
): Record<string, string> {
  return Object.fromEntries(
    questions.map(question => {
      const signature = bankIdentity({ id: question.id, question });
      return [question.id, aliases?.[signature] || signature];
    })
  );
}
