import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const layerMessage = "This import crosses a layer boundary (D7, docs/architecture.md).";
const layer = (files, group) => ({
  files,
  rules: { "no-restricted-imports": ["error", { patterns: [{ group, message: layerMessage }] }] }
});

// Each platform effect has one home module (D16); everything else gets the value or function passed in.
const effects = [
  {
    home: "src/client/state/random.ts",
    members: [
      ["Math", "random"],
      ["crypto", "getRandomValues"],
      ["crypto", "randomUUID"]
    ]
  },
  {
    home: "src/client/state/clock.ts",
    members: [
      ["Date", "now"],
      ["performance", "now"],
      ["performance", "timeOrigin"]
    ],
    syntax: ["NewExpression[callee.name='Date'][arguments.length=0]", "CallExpression[callee.name='Date']"]
  },
  {
    home: "src/client/state/storage.ts",
    globals: ["localStorage", "sessionStorage"],
    members: [
      ["window", "localStorage"],
      ["window", "sessionStorage"],
      ["globalThis", "localStorage"],
      ["globalThis", "sessionStorage"],
      ["navigator", "locks"]
    ]
  },
  {
    home: "src/client/state/http.ts",
    globals: ["fetch"],
    members: [
      ["window", "fetch"],
      ["globalThis", "fetch"]
    ]
  }
];
const moduleState = [
  "Program > VariableDeclaration[kind='let']",
  "Program > ExportNamedDeclaration > VariableDeclaration[kind='let']"
];
const htmlStrings = [
  { property: "innerHTML" },
  { property: "outerHTML" },
  { property: "insertAdjacentHTML" },
  { object: "document", property: "write" },
  { object: "document", property: "writeln" }
];
const domGlobals = [
  "document",
  "window",
  "location",
  "history",
  "navigator",
  "matchMedia",
  "ResizeObserver",
  "HTMLElement",
  "Element",
  "Node",
  "CSS"
];
const domTypes =
  "TSTypeReference[typeName.name=/^(Window|Document|Element|Node|ParentNode|SVGElement|HTML\\w*|\\w*Event)$/]";
// core/ only: time, URLs and logging come in as values.
const pureGlobals = ["setTimeout", "setInterval", "URL", "console"];
// Tiers: "ui" (no DOM limits), "state" (DOM-free), "core" (DOM-free and pure). A later block replaces a rule whole,
// so each tier repeats the rules of the tiers above it.
const clientRules = ({ home, tier = "ui" } = {}) => {
  const others = effects.filter(effect => effect.home !== home);
  const only = effect => `Only ${effect.home} may do this (D16).`;
  const noDom = "core/ and state/ never touch the page; ui/ passes values or hooks in (D7).";
  const dom =
    tier === "ui" ? [] : domGlobals.filter(name => !(name === "navigator" && home === "src/client/state/storage.ts"));
  return {
    "no-restricted-globals": [
      "error",
      ...others.flatMap(effect => (effect.globals ?? []).map(name => ({ name, message: only(effect) }))),
      ...dom.map(name => ({ name, message: noDom })),
      ...(tier === "core" ? pureGlobals.map(name => ({ name, message: "core/ is pure (D7)." })) : [])
    ],
    "no-restricted-properties": [
      "error",
      ...others.flatMap(effect =>
        effect.members.map(([object, property]) => ({ object, property, message: only(effect) }))
      ),
      ...htmlStrings.map(rule => ({ ...rule, message: "Build nodes with the DOM API; no HTML strings." }))
    ],
    "no-restricted-syntax": [
      "error",
      ...moduleState.map(selector => ({
        selector,
        message: "Module-level state belongs in AppContext or a factory closure."
      })),
      ...others.flatMap(effect => (effect.syntax ?? []).map(selector => ({ selector, message: only(effect) }))),
      ...(tier === "ui" ? [] : [{ selector: domTypes, message: noDom }])
    ]
  };
};
const notClient = ["**/server/**", "**/scripts/**"];
// Small, single-job functions in the typed backend, shared code, pure client core and tooling (D16). A stateful
// factory that outgrows them keeps its helpers at module scope, taking a small deps object, and only wires them.
const functionRules = {
  "max-lines-per-function": ["error", { max: 50, skipBlankLines: true, skipComments: true }],
  complexity: ["error", 10],
  "max-statements": ["error", 25],
  "max-params": ["error", 4],
  "max-depth": ["error", 3],
  "max-nested-callbacks": ["error", 3],
  "no-empty": ["error", { allowEmptyCatch: false }]
};

export default defineConfig(
  globalIgnores(["dist/", "content/", "playwright-report/", "test-results/", ".evidence/", "src/client/main.js"]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    rules: {
      // node:test tracks the promises of its own test and suite calls.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "describe", "it", "suite"] }]
        }
      ]
    }
  },
  {
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.json", "./tsconfig.node.json", "./tsconfig.e2e.json"],
        tsconfigRootDir: import.meta.dirname
      }
    }
  },
  { files: ["**/*.js", "**/*.mjs"], extends: [tseslint.configs.disableTypeChecked] },
  { files: ["src/client/**"], languageOptions: { globals: globals.browser } },
  {
    files: ["src/server/**", "netlify/**", "aws/**", "scripts/**", "tests/**", "*.config.*"],
    languageOptions: { globals: globals.node }
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts", "aws/**/*.ts", "netlify/**/*.mts"],
    rules: { "max-lines": ["error", { max: 350, skipBlankLines: true, skipComments: true }] }
  },
  {
    files: ["src/server/**", "src/shared/**", "src/client/core/**", "aws/**", "netlify/**", "scripts/**"],
    rules: functionRules
  },
  // tests/e2e joins once its specs are cut down (D17); today tour.spec.ts has a 95-line test.
  {
    files: ["tests/**"],
    ignores: ["tests/e2e/**"],
    rules: {
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      "no-empty": ["error", { allowEmptyCatch: false }]
    }
  },
  { files: ["src/client/**/*.ts"], rules: clientRules() },
  { files: ["src/client/state/**/*.ts"], rules: clientRules({ tier: "state" }) },
  { files: ["src/client/core/**/*.ts"], rules: clientRules({ tier: "core" }) },
  ...effects.map(({ home }) => ({ files: [home], rules: clientRules({ home, tier: "state" }) })),
  layer(["src/client/*.ts"], notClient),
  layer(["src/client/core/**"], ["**/state/**", "**/ui/**", "**/main.ts", "virtual:*", ...notClient]),
  layer(["src/client/state/**"], ["**/ui/**", "**/main.ts", "virtual:*", ...notClient]),
  layer(["src/client/ui/**"], ["**/main.ts", "virtual:*", ...notClient]),
  layer(["src/server/**"], ["**/client/**"]),
  layer(["src/shared/**"], ["**/client/**", "**/server/**"])
);
