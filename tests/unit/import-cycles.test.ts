import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const repo = path.resolve(import.meta.dirname, "../..");
const roots = ["src/client", "src/server", "src/shared", "scripts"];
const files = roots.flatMap(root =>
  readdirSync(path.join(repo, root), { recursive: true, encoding: "utf8" })
    .filter(file => /\.m?ts$/.test(file))
    .map(file => path.join(repo, root, file))
);

/** Relative imports and re-exports that load a module at runtime; `import type` and `export type` are erased. */
function valueImports(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  return source.statements.flatMap(statement => {
    if (ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword)
      return [];
    if (!ts.isImportDeclaration(statement) && !(ts.isExportDeclaration(statement) && !statement.isTypeOnly)) return [];
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith(".")) return [];
    const target = path.resolve(path.dirname(file), specifier.text);
    return files.includes(target) ? [target] : [];
  });
}

test("no value-import cycle in src/client, src/server, src/shared or scripts (layer rules cannot see cycles in a layer)", () => {
  const edges = new Map(files.map(file => [file, valueImports(file)]));
  const done = new Set<string>();
  const visit = (file: string, trail: string[]): void => {
    if (trail.includes(file)) {
      const cycle = [...trail.slice(trail.indexOf(file)), file].map(item => path.relative(repo, item));
      assert.fail(`Import cycle: ${cycle.join(" → ")}`);
    }
    if (done.has(file)) return;
    for (const next of edges.get(file) ?? []) visit(next, [...trail, file]);
    done.add(file);
  };
  for (const file of files) visit(file, []);
});
