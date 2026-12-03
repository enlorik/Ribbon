import type { ExpectedCause, ExpectedRelationship } from "../../src/eval/evaluate.js";
import type { NormalizedDiagnostic } from "../../src/core/types.js";

export interface EvalCorpusCase {
  name: string;
  files: Record<string, string>;
  tsconfig?: string;
  diagnostics: NormalizedDiagnostic[];
  expectedCauses: ExpectedCause[];
  expectedRelationships?: ExpectedRelationship[];
}

function missingProperty(
  id: string,
  file: string,
  typeName: string,
  symbol: string,
  line: number,
): NormalizedDiagnostic {
  return {
    id,
    source: "typescript",
    severity: "error",
    category: "missing-symbol",
    file,
    line,
    column: 10,
    code: "TS2339",
    symbol,
    typeName,
    message: `Property '${symbol}' does not exist on type '${typeName}'.`,
    raw: `${file}(${line},10): error TS2339: Property '${symbol}' does not exist on type '${typeName}'.`,
  };
}

function missingSymbol(
  id: string,
  file: string,
  symbol: string,
  line: number,
): NormalizedDiagnostic {
  return {
    id,
    source: "typescript",
    severity: "error",
    category: "missing-symbol",
    file,
    line,
    column: 3,
    code: "TS2304",
    symbol,
    message: `Cannot find name '${symbol}'.`,
    raw: `${file}(${line},3): error TS2304: Cannot find name '${symbol}'.`,
  };
}

export const evalCorpus: EvalCorpusCase[] = [
  {
    name: "repeated User.name storm",
    files: {
      "src/types/user.ts": "export interface User { id: string }\n",
      "src/Profile.tsx": "import type { User } from './types/user.js';\nexport const profile = (u: User) => u.name;\n",
      "src/Card.tsx": "import type { User } from './types/user.js';\nexport const card = (u: User) => u.name;\n",
      "src/Edit.tsx": "import type { User } from './types/user.js';\nexport const edit = (u: User) => u.name;\n",
    },
    diagnostics: [
      missingProperty("user-name-1", "src/Profile.tsx", "User", "name", 2),
      missingProperty("user-name-2", "src/Card.tsx", "User", "name", 2),
      missingProperty("user-name-3", "src/Edit.tsx", "User", "name", 2),
    ],
    expectedCauses: [
      {
        id: "user-name",
        diagnosticIds: ["user-name-1", "user-name-2", "user-name-3"],
        rootFile: "src/types/user.ts",
        expectedTitle: "Missing property: User.name",
      },
    ],
  },
  {
    name: "reachable definition beats duplicate",
    files: {
      "src/types/user.ts": "export interface User { id: string }\n",
      "src/legacy/user.ts": "export interface User { id: string }\n",
      "src/Profile.tsx": "import type { User } from './types/user.js';\nexport const profile = (u: User) => u.name;\n",
    },
    diagnostics: [
      missingProperty("reachable-user-name", "src/Profile.tsx", "User", "name", 2),
    ],
    expectedCauses: [
      {
        id: "reachable-user",
        diagnosticIds: ["reachable-user-name"],
        rootFile: "src/types/user.ts",
        expectedTitle: "Missing property: User.name",
      },
    ],
  },
  {
    name: "missing symbol definition",
    files: {
      "src/lib/client.ts": "export function createClient() { return {}; }\n",
      "src/app.ts": "export const app = createClient();\n",
    },
    diagnostics: [
      missingSymbol("missing-client", "src/app.ts", "createClient", 1),
    ],
    expectedCauses: [
      {
        id: "create-client",
        diagnosticIds: ["missing-client"],
        rootFile: "src/lib/client.ts",
        expectedTitle: "Missing symbol: createClient",
      },
    ],
  },
  {
    name: "two independent missing properties",
    files: {
      "src/types/user.ts": "export interface User { id: string }\n",
      "src/types/order.ts": "export interface Order { id: string }\n",
      "src/Dashboard.tsx": [
        "import type { User } from './types/user.js';",
        "import type { Order } from './types/order.js';",
        "export const row = (u: User, o: Order) => [u.name, o.total];",
        "",
      ].join("\n"),
    },
    diagnostics: [
      missingProperty("dashboard-user-name", "src/Dashboard.tsx", "User", "name", 3),
      missingProperty("dashboard-order-total", "src/Dashboard.tsx", "Order", "total", 3),
    ],
    expectedCauses: [
      {
        id: "dashboard-user",
        diagnosticIds: ["dashboard-user-name"],
        rootFile: "src/types/user.ts",
        expectedTitle: "Missing property: User.name",
      },
      {
        id: "dashboard-order",
        diagnosticIds: ["dashboard-order-total"],
        rootFile: "src/types/order.ts",
        expectedTitle: "Missing property: Order.total",
      },
    ],
  },
  {
    name: "known wildcard alias limitation",
    files: {
      "src/models/user.ts": "export interface User { id: string }\n",
      "src/aaa/user.ts": "export interface User { id: string }\n",
      "src/Profile.tsx": "import type { User } from 'models/user';\nexport const profile = (u: User) => u.name;\n",
    },
    tsconfig: JSON.stringify(
      {
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "*": ["src/*"],
          },
        },
      },
      null,
      2,
    ),
    diagnostics: [
      missingProperty("wildcard-user-name", "src/Profile.tsx", "User", "name", 2),
    ],
    expectedCauses: [
      {
        id: "wildcard-user",
        diagnosticIds: ["wildcard-user-name"],
        rootFile: "src/models/user.ts",
        expectedTitle: "Missing property: User.name",
      },
    ],
  },  {
    name: "tsconfig extends alias",
    files: {
      "tsconfig.base.json": JSON.stringify(
        {
          compilerOptions: {
            baseUrl: ".",
            paths: {
              "@/*": ["src/*"],
            },
          },
        },
        null,
        2,
      ),
      "src/types/user.ts": "export interface User { id: string }\n",
      "src/legacy/user.ts": "export interface User { id: string }\n",
      "src/Profile.tsx": "import type { User } from '@/types/user';\nexport const profile = (u: User) => u.name;\n",
    },
    tsconfig: JSON.stringify({ extends: "./tsconfig.base.json" }, null, 2),
    diagnostics: [
      missingProperty("extends-user-name", "src/Profile.tsx", "User", "name", 2),
    ],
    expectedCauses: [
      {
        id: "extends-user",
        diagnosticIds: ["extends-user-name"],
        rootFile: "src/types/user.ts",
        expectedTitle: "Missing property: User.name",
      },
    ],
  },
  {
    name: "re-export chain with runtime extensions",
    files: {
      "src/models/user.ts": "export interface User { id: string }\n",
      "src/legacy/user.ts": "export interface User { id: string }\n",
      "src/models/index.ts": "export type { User } from './user.js';\n",
      "src/Profile.tsx": "import type { User } from './models/index.js';\nexport const profile = (u: User) => u.name;\n",
    },
    diagnostics: [
      missingProperty("reexport-user-name", "src/Profile.tsx", "User", "name", 2),
    ],
    expectedCauses: [
      {
        id: "reexport-user",
        diagnosticIds: ["reexport-user-name"],
        rootFile: "src/models/user.ts",
        expectedTitle: "Missing property: User.name",
      },
    ],
  },
  {
    name: "declaration file resolution",
    files: {
      "src/types.d.ts": "export interface User { id: string }\n",
      "src/legacy/user.ts": "export interface User { id: string }\n",
      "src/Profile.tsx": "import type { User } from './types';\nexport const profile = (u: User) => u.name;\n",
    },
    diagnostics: [
      missingProperty("declaration-user-name", "src/Profile.tsx", "User", "name", 2),
    ],
    expectedCauses: [
      {
        id: "declaration-user",
        diagnosticIds: ["declaration-user-name"],
        rootFile: "src/types.d.ts",
        expectedTitle: "Missing property: User.name",
      },
    ],
  },
  {
    name: "fake import template text is ignored",
    files: {
      "src/models/user.ts": "export interface User { id: string }\n",
      "src/aaa/user.ts": "export interface User { id: string }\n",
      "src/Profile.tsx": [
        "const note = \x60copied from './aaa/user'\x60;",
        "import type { User } from './models/user.js';",
        "export const profile = (u: User) => u.name;",
        "",
      ].join("\n"),
    },
    diagnostics: [
      missingProperty("fake-text-user-name", "src/Profile.tsx", "User", "name", 3),
    ],
    expectedCauses: [
      {
        id: "fake-text-user",
        diagnosticIds: ["fake-text-user-name"],
        rootFile: "src/models/user.ts",
        expectedTitle: "Missing property: User.name",
      },
    ],
  },
  {
    name: "multi-family upstream syntax cascade",
    files: {
      "src/types/user.ts": "export interface User { id: string\n",
      "src/Profile.tsx": [
        "import type { User } from './types/user.js';",
        "export const profile = (u: User) => u.name;",
        "export const label: string = 42;",
        "",
      ].join("\n"),
    },
    diagnostics: [
      {
        id: "cascade-syntax",
        source: "typescript",
        severity: "error",
        category: "syntax",
        file: "src/types/user.ts",
        line: 1,
        column: 35,
        code: "TS1005",
        message: "'}' expected.",
        raw: "src/types/user.ts(1,35): error TS1005: '}' expected.",
      },
      missingProperty("cascade-name", "src/Profile.tsx", "User", "name", 2),
      {
        id: "cascade-type",
        source: "typescript",
        severity: "error",
        category: "type",
        file: "src/Profile.tsx",
        line: 3,
        column: 14,
        code: "TS2322",
        message: "Type 'number' is not assignable to type 'string'.",
        raw: "src/Profile.tsx(3,14): error TS2322: Type 'number' is not assignable to type 'string'.",
      },
    ],
    expectedCauses: [
      {
        id: "broken-user-syntax",
        diagnosticIds: ["cascade-syntax"],
        rootFile: "src/types/user.ts",
        expectedTitle: "Syntax issue near src/types/user.ts:1",
      },
      {
        id: "profile-name",
        diagnosticIds: ["cascade-name"],
        rootFile: "src/types/user.ts",
        expectedTitle: "Missing property: User.name",
      },
      {
        id: "profile-type",
        diagnosticIds: ["cascade-type"],
        rootFile: "src/Profile.tsx",
        expectedTitle: "Type mismatch: TS2322",
      },
    ],
    expectedRelationships: [
      { upstreamCauseId: "broken-user-syntax", downstreamCauseId: "profile-name" },
      { upstreamCauseId: "broken-user-syntax", downstreamCauseId: "profile-type" },
    ],
  },
  {
    name: "repeated test failures share implementation root",
    files: {
      "src/cart.ts": "export function calculateTotal() { return 0; }\n",
      "tests/cart-a.test.ts": "export {};\n",
      "tests/cart-b.test.ts": "export {};\n",
    },
    diagnostics: [
      {
        id: "cart-test-a",
        source: "test",
        severity: "error",
        category: "test",
        file: "src/cart.ts",
        line: 1,
        column: 17,
        symbol: "calculateTotal",
        testName: "cart > first total",
        message: "expected 0 to be 10",
        raw: "fixture",
        relatedFiles: ["tests/cart-a.test.ts", "src/cart.ts"],
      },
      {
        id: "cart-test-b",
        source: "test",
        severity: "error",
        category: "test",
        file: "src/cart.ts",
        line: 1,
        column: 17,
        symbol: "calculateTotal",
        testName: "cart > second total",
        message: "expected 0 to be 20",
        raw: "fixture",
        relatedFiles: ["tests/cart-b.test.ts", "src/cart.ts"],
      },
    ],
    expectedCauses: [
      {
        id: "cart-total-tests",
        diagnosticIds: ["cart-test-a", "cart-test-b"],
        rootFile: "src/cart.ts",
        expectedTitle: "Test failure: calculateTotal",
      },
    ],
  },
  {
    name: "repeated runtime failures share implementation root",
    files: {
      "src/user.ts": "export function loadUser() { throw new TypeError('boom'); }\n",
    },
    diagnostics: [
      {
        id: "runtime-user-a",
        source: "runtime",
        severity: "error",
        category: "runtime",
        errorType: "TypeError",
        file: "src/user.ts",
        line: 1,
        column: 17,
        symbol: "loadUser",
        message: "Cannot read properties of undefined",
        raw: "fixture",
      },
      {
        id: "runtime-user-b",
        source: "runtime",
        severity: "error",
        category: "runtime",
        errorType: "TypeError",
        file: "src/user.ts",
        line: 1,
        column: 17,
        symbol: "loadUser",
        message: "Cannot read properties of undefined",
        raw: "fixture",
      },
    ],
    expectedCauses: [
      {
        id: "runtime-load-user",
        diagnosticIds: ["runtime-user-a", "runtime-user-b"],
        rootFile: "src/user.ts",
        expectedTitle: "Runtime error: TypeError in loadUser",
      },
    ],
  },

];
