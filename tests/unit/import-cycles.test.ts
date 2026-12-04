import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const repo = path.resolve(import.meta.dirname, "../..");
const roots = ["src/client", "src/server", "src/shared", "scripts"];
const files = new Set(
  roots.flatMap(root =>
    readdirSync(path.join(repo, root), { recursive: true, encoding: "utf8" })
      .filter(file => /\.m?ts$/.test(file))
      .map(file => path.join(repo, root, file))
  )
);

/** Resolves a relative specifier as written, `.js`/`.mjs` to `.ts`/`.mts`, extensionless, or a folder index. */
function resolveSpecifier(from: string, specifier: string, exists: (candidate: string) => boolean): string | undefined {
  const target = path.resolve(path.dirname(from), specifier);
  const candidates = [
    target,
    target.replace(/\.js$/, ".ts"),
    target.replace(/\.mjs$/, ".mts"),
    `${target}.ts`,
    `${target}.mts`,
    path.join(target, "index.ts")
  ];
  return candidates.find(exists);
}

function relativeSpecifiers(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const collect = (specifier: ts.Expression | undefined) => {
    if (specifier && ts.isStringLiteral(specifier) && specifier.text.startsWith(".")) found.push(specifier.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
      collect(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
      collect(node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      collect(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Relative runtime imports, re-exports (including `export * from`), and dynamic `import()`. */
function valueImports(file: string, known: ReadonlySet<string>): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  return relativeSpecifiers(source).flatMap(specifier => {
    if (specifier.endsWith(".css")) return [];
    const target = resolveSpecifier(file, specifier, candidate => known.has(candidate) || existsSync(candidate));
    assert.ok(target, `Unresolved relative specifier "${specifier}" in ${path.relative(repo, file)}`);
    return known.has(target) ? [target] : [];
  });
}

test("relative specifiers resolve with and without extensions, .mts, and folder indexes", () => {
  const known = new Set(["/app/core/a.ts", "/app/core/b.mts", "/app/state/index.ts"]);
  const has = (candidate: string) => known.has(candidate);
  const from = "/app/ui/view.ts";
  for (const specifier of ["../core/a.ts", "../core/a.js", "../core/a"])
    assert.equal(resolveSpecifier(from, specifier, has), "/app/core/a.ts", specifier);
  for (const specifier of ["../core/b.mts", "../core/b.mjs", "../core/b"])
    assert.equal(resolveSpecifier(from, specifier, has), "/app/core/b.mts", specifier);
  assert.equal(resolveSpecifier(from, "../state", has), "/app/state/index.ts");
  assert.equal(resolveSpecifier(from, "../missing", has), undefined);
});

test("relativeSpecifiers finds static imports, export *, and dynamic import() while ignoring type-only imports", () => {
  const source = ts.createSourceFile(
    "sample.ts",
    [
      'import { a } from "./a.ts";',
      'import type { T } from "./type-only.ts";',
      'export * from "./barrel.ts";',
      'export type { U } from "./type-export.ts";',
      'const lazy = () => import("./lazy.ts");',
      'import external from "node:fs";'
    ].join("\n"),
    ts.ScriptTarget.Latest
  );
  assert.deepEqual(relativeSpecifiers(source), ["./a.ts", "./barrel.ts", "./lazy.ts"]);
});

test("no value-import cycle or unresolved relative specifier in src/client, src/server, src/shared or scripts", () => {
  const edges = new Map([...files].map(file => [file, valueImports(file, files)]));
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
