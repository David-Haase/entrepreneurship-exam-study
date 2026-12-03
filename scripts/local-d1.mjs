import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function createLocalD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../drizzle/0000_study_progress.sql", import.meta.url), "utf8"));
  return {
    sqlite,
    binding: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return {
          bind(...args) {
            return {
              first: async () => statement.get(...args) ?? null,
              all: async () => ({ results: statement.all(...args) }),
              run: async () => ({ meta: statement.run(...args) })
            };
          }
        };
      }
    }
  };
}
