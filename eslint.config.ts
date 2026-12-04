import js from "@eslint/js";
import type { Linter } from "eslint";
import { defineConfig, globalIgnores, type ConfigObject } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

interface ImportPattern {
  readonly regex: string;
  readonly message: string;
}

interface EffectHome {
  readonly home: string;
  readonly globals?: readonly string[];
  readonly members: readonly (readonly [string, string])[];
  readonly syntax?: readonly string[];
}

interface PropertyRule {
  readonly object?: string;
  readonly property: string;
}

type ClientTier = "ui" | "state" | "core";

interface ClientRuleOptions {
  readonly home?: string;
  readonly tier?: ClientTier;
  readonly allowClick?: boolean;
}

const layerMessage = "This import crosses a layer boundary (docs/architecture.md).";
const relativeImportRules: readonly ImportPattern[] = [
  {
    regex: "^\\.(?:\\.?$|\\.?/.*(?<!\\.(?:ts|css)))$",
    message: "Relative imports must end in .ts or .css so layer rules and Node see them."
  },
  { regex: "(^|/)index(?:\\.ts)?$", message: "Import the module directly instead of using an index.ts barrel." }
];
const folder = (names: readonly string[]): string => `(^|/)(${names.join("|")})(/|$)`;
const layer = (files: string[], forbidden: readonly string[], extra: readonly ImportPattern[] = []): ConfigObject => ({
  files,
  rules: {
    "no-restricted-imports": [
      "error",
      { patterns: [...extra, ...forbidden.map(regex => ({ regex, message: layerMessage }))] }
    ]
  }
});
const entryModule = "(^|/)main(\\.[cm]?[jt]s)?$";
const virtualModules = "^virtual:";
const notClient = folder(["server", "scripts"]);

const commentOnlyCatch = {
  selector: "CatchClause > BlockStatement[body.length=0]",
  message: "Handle or log the error; empty or comment-only catch blocks are forbidden."
};
const noDynamicImport = {
  selector: "ImportExpression",
  message: "Import statically so layer rules and the cycle test can inspect it."
};
const noExportAll = {
  selector: "ExportAllDeclaration",
  message: "Use explicit named exports instead of export *."
};
const noTryCatch = {
  selector: "TryStatement[handler]",
  message: "Only boundary modules (decode.ts, storage.ts, http.ts, ui/io.ts, ui/bootstrap.ts) may catch exceptions."
};
const noPromiseCatch = {
  selector: "CallExpression[callee.property.name='catch']",
  message: "Only boundary modules (decode.ts, storage.ts, http.ts, ui/io.ts, ui/bootstrap.ts) may use .catch()."
};
const noJsonParse = {
  object: "JSON",
  property: "parse",
  message: "Parse JSON through src/shared/decode.ts so syntax errors become Results."
};

const functionRules: Linter.RulesRecord = {
  "max-lines-per-function": ["error", { max: 50, skipBlankLines: true, skipComments: true }],
  complexity: ["error", 10],
  "max-statements": ["error", 25],
  "max-params": ["error", 4],
  "max-depth": ["error", 3],
  "max-nested-callbacks": ["error", 3],
  "no-empty": ["error", { allowEmptyCatch: false }]
};

// Each browser platform effect has a single home module; everything else receives values or functions as arguments.
const effects: readonly EffectHome[] = [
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

const platformAliases = ["globalThis", "self"];
const windowMembers = ["Math", "Date", "crypto", "performance", "navigator"];
const moduleState = [
  "Program > VariableDeclaration[kind='let']",
  "Program > ExportNamedDeclaration > VariableDeclaration[kind='let']"
];
const htmlStrings: readonly PropertyRule[] = [
  { property: "innerHTML" },
  { property: "outerHTML" },
  { property: "insertAdjacentHTML" },
  { property: "createContextualFragment" },
  { property: "parseFromString" },
  { property: "setHTMLUnsafe" },
  { property: "parseHTMLUnsafe" },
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
const pureGlobals = ["setTimeout", "setInterval", "URL", "console"];
const clientCatchHomes = new Set([
  "src/client/state/storage.ts",
  "src/client/state/http.ts",
  "src/client/ui/io.ts",
  "src/client/ui/bootstrap.ts"
]);

// Tiers: "ui" (DOM allowed), "state" (DOM-free), "core" (DOM-free and pure). Because a later flat-config block
// replaces a rule whole, each tier builds the full rule set it needs.
const clientRules = ({ home, tier = "ui", allowClick = false }: ClientRuleOptions = {}): Linter.RulesRecord => {
  const others = effects.filter(effect => effect.home !== home);
  const only = (effect: EffectHome): string => `Only ${effect.home} may do this.`;
  const noDom = "core/ and state/ never touch the page; ui/ passes values or hooks in.";
  const dom =
    tier === "ui" ? [] : domGlobals.filter(name => !(name === "navigator" && home === "src/client/state/storage.ts"));
  const allowCatch = home !== undefined && clientCatchHomes.has(home);
  return {
    "no-restricted-globals": [
      "error",
      ...platformAliases.map(name => ({ name, message: "Use the effect homes instead of the global object." })),
      { name: "DOMParser", message: "Build nodes with the DOM API; no HTML parsing." },
      ...others.flatMap(effect => (effect.globals ?? []).map(name => ({ name, message: only(effect) }))),
      ...dom.map(name => ({ name, message: noDom })),
      ...(tier === "core" ? pureGlobals.map(name => ({ name, message: "core/ is pure." })) : [])
    ],
    "no-restricted-properties": [
      "error",
      noJsonParse,
      ...others.flatMap(effect =>
        effect.members.map(([object, property]) => ({ object, property, message: only(effect) }))
      ),
      ...windowMembers.map(property => ({ object: "window", property, message: "Use the effect homes." })),
      ...htmlStrings.map(rule => ({ ...rule, message: "Build nodes with the DOM API; no HTML strings." })),
      ...(tier === "ui" && !allowClick
        ? [{ property: "click", message: "Dispatch actions directly; only ui/io.ts may trigger synthetic clicks." }]
        : [])
    ],
    "no-restricted-syntax": [
      "error",
      commentOnlyCatch,
      noDynamicImport,
      noExportAll,
      ...moduleState.map(selector => ({
        selector,
        message: "Module-level mutable state belongs in a factory closure."
      })),
      ...others.flatMap(effect => (effect.syntax ?? []).map(selector => ({ selector, message: only(effect) }))),
      ...(allowCatch ? [] : [noTryCatch, noPromiseCatch]),
      ...(tier === "ui" ? [] : [{ selector: domTypes, message: noDom }])
    ]
  };
};

export default defineConfig(
  globalIgnores(["dist/", "content/", "playwright-report/", "test-results/", ".evidence/"]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      // node:test tracks the promises of its own test and suite calls.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "describe", "it", "suite"] }]
        }
      ],
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-restricted-syntax": ["error", commentOnlyCatch]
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
    rules: {
      ...functionRules,
      "max-lines": ["error", { max: 350, skipBlankLines: true, skipComments: true }],
      "no-restricted-properties": ["error", noJsonParse],
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }]
    }
  },
  {
    files: ["src/shared/decode.ts"],
    rules: {
      "no-restricted-properties": "off",
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "as", objectLiteralTypeAssertions: "never" }
      ]
    }
  },
  {
    files: ["src/client/ui/dom.ts"],
    rules: {
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "as", objectLiteralTypeAssertions: "never" }
      ]
    }
  },
  // tests/e2e stays outside the function and file limits until the characterization suite is slimmed down.
  {
    files: ["tests/{unit,server,content}/**/*.ts"],
    rules: {
      ...functionRules,
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      "max-lines": ["error", { max: 350, skipBlankLines: true, skipComments: true }]
    }
  },
  {
    files: ["src/shared/**/*.ts"],
    rules: { "no-restricted-syntax": ["error", commentOnlyCatch, noDynamicImport, noExportAll] }
  },
  { files: ["src/client/**/*.ts"], rules: clientRules() },
  { files: ["src/client/ui/io.ts"], rules: clientRules({ home: "src/client/ui/io.ts", tier: "ui", allowClick: true }) },
  { files: ["src/client/ui/bootstrap.ts"], rules: clientRules({ home: "src/client/ui/bootstrap.ts", tier: "ui" }) },
  { files: ["src/client/state/**/*.ts"], rules: clientRules({ tier: "state" }) },
  { files: ["src/client/core/**/*.ts"], rules: clientRules({ tier: "core" }) },
  ...effects.map(({ home }) => ({ files: [home], rules: clientRules({ home, tier: "state" }) })),
  // Rules that do not fit are changed in this file with their reason, never switched off inline.
  { files: ["src/client/**", "src/shared/**"], linterOptions: { noInlineConfig: true } },
  layer(["src/client/*.ts"], [notClient], relativeImportRules),
  layer(["src/client/core/**"], [folder(["state", "ui"]), entryModule, virtualModules, notClient], relativeImportRules),
  layer(["src/client/state/**"], [folder(["ui"]), entryModule, virtualModules, notClient], relativeImportRules),
  layer(["src/client/ui/**"], [entryModule, virtualModules, notClient], relativeImportRules),
  layer(["src/server/**"], [folder(["client", "scripts"])]),
  layer(["src/shared/**"], [folder(["client", "server", "scripts"])], relativeImportRules)
);
