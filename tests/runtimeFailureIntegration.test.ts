import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clusterCauseRibbons } from "../src/core/cluster.js";
import { buildProjectIndex } from "../src/project/projectIndex.js";
import { parseRuntimeOutput } from "../src/parsers/parseRuntime.js";
import type { ProjectInfo } from "../src/core/types.js";

describe("runtime failure cause ribbons", () => {
  it("collapses repeated runtime failures onto one implementation origin", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ribbon-runtime-"));
    try {
      mkdirSync(path.join(root, "src"), { recursive: true });
      writeFileSync(
        path.join(root, "src/user.ts"),
        "export function loadUser() { throw new TypeError('boom'); }\n",
      );
      writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }));
      writeFileSync(path.join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }));

      const output = [
        "TypeError: Cannot read properties of undefined",
        "    at wrapper (node_modules/pkg/index.js:2:1)",
        "    at loadUser (src/user.ts:1:17)",
        "    at node:internal/process/task_queues:95:5",
        "",
        "TypeError: Cannot read properties of undefined",
        "    at wrapper (node_modules/pkg/index.js:2:1)",
        "    at loadUser (src/user.ts:1:17)",
      ].join("\n");

      const diagnostics = parseRuntimeOutput(output);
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
      expect(clusters[0]?.title).toBe("Runtime error: TypeError in loadUser");
      expect(clusters[0]?.diagnostics).toHaveLength(2);
      expect(clusters[0]?.originCandidates[0]?.file).toBe("src/user.ts");
      expect(
        clusters[0]?.originCandidates.some((candidate) =>
          candidate.file.includes("node_modules"),
        ),
      ).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
