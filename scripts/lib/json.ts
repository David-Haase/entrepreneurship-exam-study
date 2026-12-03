import { readFileSync } from "node:fs";
import { parseJson } from "../../src/shared/decode.ts";

/** Parses a JSON file; a syntax error names the file and keeps the parser's position. */
export function readJson(file: string): unknown {
  const parsed = parseJson(readFileSync(file, "utf8"));
  if (!parsed.ok) throw new Error(`${file}: ${parsed.error.message}`);
  return parsed.value;
}
