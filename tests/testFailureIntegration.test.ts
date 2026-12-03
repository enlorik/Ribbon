import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clusterCauseRibbons } from "../src/core/cluster.js";
import { buildProjectIndex } from "../src/project/projectIndex.js";
import { parseTestOutput } from "../src/parsers/parseTest.js";
import type { ProjectInfo } from "../src/core/types.js";

describe("test failure cause ribbons", () => {
  it("collapses repeated failing tests onto one implementation origin", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ribbon-tests-"));
    try {
      mkdirSync(path.join(root, "src"), { recursive: true });
      mkdirSync(path.join(root, "tests"), { recursive: true });
      writeFileSync(
        path.join(root, "src/cart.ts"),
        "export function calculateTotal() { return 0; }\n",
      );
      writeFileSync(path.join(root, "tests/cart-a.test.ts"), "export {};\n");
      writeFileSync(path.join(root, "tests/cart-b.test.ts"), "export {};\n");
      writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }));
      writeFileSync(path.join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }));

      const output = [
        " FAIL  tests/cart-a.test.ts > cart > first total",
        "AssertionError: expected 0 to be 10",
        " ❯ calculateTotal src/cart.ts:1:17",
        " ❯ tests/cart-a.test.ts:5:2",
        " FAIL  tests/cart-b.test.ts > cart > second total",
        "AssertionError: expected 0 to be 20",
        " ❯ calculateTotal src/cart.ts:1:17",
        " ❯ tests/cart-b.test.ts:5:2",
      ].join("\n");

      const diagnostics = parseTestOutput(output);
      const project: ProjectInfo = {
        root,
        packageJsonPath: path.join(root, "package.json"),
        packageManager: "npm",
        hasTsconfig: true,
        tsconfigPath: path.join(root, "tsconfig.json"),
        hasEslintConfig: false,
        scripts: {},
        git: { isRepo: true, changedFiles: [] },
      };
      const index = buildProjectIndex(root, 2000, project.tsconfigPath);
      const clusters = clusterCauseRibbons(diagnostics, project, { projectIndex: index });

      expect(diagnostics).toHaveLength(2);
      expect(clusters).toHaveLength(1);
      expect(clusters[0]?.title).toBe("Test failure: calculateTotal");
      expect(clusters[0]?.diagnostics).toHaveLength(2);
      expect(clusters[0]?.originCandidates[0]?.file).toBe("src/cart.ts");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
