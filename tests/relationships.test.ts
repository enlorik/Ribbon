import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clusterCauseRibbons } from "../src/core/cluster.js";
import {
  inferCauseRelationships,
  orderClustersByCausality,
} from "../src/core/relationships.js";
import { buildProjectIndex } from "../src/project/projectIndex.js";
import type {
  CauseCluster,
  CauseRelationship,
  NormalizedDiagnostic,
  ProjectInfo,
} from "../src/core/types.js";

function diagnostic(overrides: Partial<NormalizedDiagnostic>): NormalizedDiagnostic {
  return {
    id: "d",
    source: "typescript",
    severity: "error",
    category: "type",
    message: "diagnostic",
    raw: "diagnostic",
    ...overrides,
  };
}

function withProject(
  files: Record<string, string>,
  run: (project: ProjectInfo, root: string) => void,
): void {
  const root = mkdtempSync(path.join(os.tmpdir(), "ribbon-rel-"));
  try {
    for (const [relative, content] of Object.entries(files)) {
      const absolute = path.join(root, relative);
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
    }
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }));
    writeFileSync(path.join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }));

    run(
      {
        root,
        packageJsonPath: path.join(root, "package.json"),
        packageManager: "npm",
        hasTsconfig: true,
        tsconfigPath: path.join(root, "tsconfig.json"),
        hasEslintConfig: false,
        scripts: {},
        git: { isRepo: true, changedFiles: [] },
      },
      root,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function syntheticCluster(id: string): CauseCluster {
  return {
    id,
    title: id,
    category: "type",
    severity: "error",
    diagnostics: [],
    originCandidates: [],
    confidence: 0.5,
    suggestedFirstAction: "inspect",
    explanation: "fixture",
    evidence: [],
  };
}

describe("inferCauseRelationships", () => {
  it("links a syntax root to multiple downstream diagnostic families", () => {
    withProject(
      {
        "src/types/user.ts": "export interface User { id: string\n",
        "src/Profile.tsx": [
          "import type { User } from './types/user.js';",
          "export const profile = (u: User) => u.name;",
          "export const label: string = 42;",
          "",
        ].join("\n"),
      },
      (project, root) => {
        const diagnostics = [
          diagnostic({
            id: "missing-name",
            code: "TS2339",
            category: "missing-symbol",
            symbol: "name",
            typeName: "User",
            file: "src/Profile.tsx",
            line: 2,
          }),
          diagnostic({
            id: "type-mismatch",
            code: "TS2322",
            category: "type",
            file: "src/Profile.tsx",
            line: 3,
          }),
          diagnostic({
            id: "syntax-root",
            code: "TS1005",
            category: "syntax",
            file: "src/types/user.ts",
            line: 1,
          }),
        ];
        const index = buildProjectIndex(root, 2000, project.tsconfigPath);
        const clusters = clusterCauseRibbons(diagnostics, project, { projectIndex: index });
        const relationships = inferCauseRelationships(clusters, index);

        const syntax = clusters.find((cluster) => cluster.category === "syntax");
        const missing = clusters.find((cluster) => cluster.title === "Missing property: User.name");
        const type = clusters.find((cluster) => cluster.category === "type");

        expect(syntax).toBeDefined();
        expect(missing).toBeDefined();
        expect(type).toBeDefined();

        expect(relationships).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              upstreamClusterId: syntax!.id,
              downstreamClusterId: missing!.id,
            }),
            expect.objectContaining({
              upstreamClusterId: syntax!.id,
              downstreamClusterId: type!.id,
            }),
          ]),
        );

        expect(
          relationships.some(
            (relationship) =>
              relationship.upstreamClusterId === missing!.id &&
              relationship.downstreamClusterId === type!.id,
          ),
        ).toBe(false);

        const ordered = orderClustersByCausality(clusters, relationships);
        expect(ordered[0]?.id).toBe(syntax!.id);
      },
    );
  });

  it("does not link unrelated ribbons that merely coexist in one project", () => {
    withProject(
      {
        "src/admin.ts": "export const admin = ;\n",
        "src/shop.ts": "export const count: string = 1;\n",
      },
      (project, root) => {
        const diagnostics = [
          diagnostic({
            id: "admin-syntax",
            code: "TS1109",
            category: "syntax",
            file: "src/admin.ts",
            line: 1,
          }),
          diagnostic({
            id: "shop-type",
            code: "TS2322",
            category: "type",
            file: "src/shop.ts",
            line: 1,
          }),
        ];
        const index = buildProjectIndex(root, 2000, project.tsconfigPath);
        const clusters = clusterCauseRibbons(diagnostics, project, { projectIndex: index });

        expect(inferCauseRelationships(clusters, index)).toEqual([]);
      },
    );
  });

  it("does not treat same-file co-location as missing-symbol ancestry", () => {
    withProject(
      {
        "src/app.ts": [
          "console.log(unknownName);",
          "export const label: string = 42;",
          "",
        ].join("\n"),
      },
      (project, root) => {
        const diagnostics = [
          diagnostic({
            id: "unknown-name",
            code: "TS2304",
            category: "missing-symbol",
            symbol: "unknownName",
            file: "src/app.ts",
            line: 1,
          }),
          diagnostic({
            id: "unrelated-type",
            code: "TS2322",
            category: "type",
            file: "src/app.ts",
            line: 2,
          }),
        ];
        const index = buildProjectIndex(root, 2000, project.tsconfigPath);
        const clusters = clusterCauseRibbons(diagnostics, project, { projectIndex: index });

        expect(inferCauseRelationships(clusters, index)).toEqual([]);
      },
    );
  });

  it("breaks ambiguous cycles deterministically", () => {
    const clusters = [syntheticCluster("a"), syntheticCluster("b"), syntheticCluster("c")];
    const relationships: CauseRelationship[] = [
      {
        upstreamClusterId: "a",
        downstreamClusterId: "b",
        score: 90,
        confidence: 0.9,
        reasons: ["fixture"],
      },
      {
        upstreamClusterId: "b",
        downstreamClusterId: "c",
        score: 80,
        confidence: 0.8,
        reasons: ["fixture"],
      },
    ];

    expect(orderClustersByCausality(clusters, relationships).map((cluster) => cluster.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});
