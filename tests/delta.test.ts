import { describe, expect, it } from "vitest";
import { compareCheckResults, formatRibbonDelta } from "../src/core/delta.js";
import type { CauseCluster, CheckResult, ProjectInfo } from "../src/core/types.js";

const project: ProjectInfo = {
  root: "/project",
  packageManager: "npm",
  hasTsconfig: true,
  hasEslintConfig: false,
  scripts: {},
  git: { isRepo: true, changedFiles: [] },
};

function cluster(
  id: string,
  title: string,
  diagnosticCount: number,
  origin = "src/app.ts",
): CauseCluster {
  return {
    id,
    title,
    category: "type",
    severity: "error",
    diagnostics: Array.from({ length: diagnosticCount }, (_, index) => ({
      id: id + "-" + index,
      source: "typescript" as const,
      severity: "error" as const,
      category: "type" as const,
      file: "src/app.ts",
      message: "problem",
      raw: "problem",
    })),
    originCandidates: [{ file: origin, score: 20, reasons: ["fixture"] }],
    confidence: 0.8,
    suggestedFirstAction: "inspect",
    explanation: "fixture",
    evidence: ["fixture"],
  };
}

function result(clusters: CauseCluster[]): CheckResult {
  return {
    project,
    diagnostics: clusters.flatMap((item) => item.diagnostics),
    clusters,
    relationships: [],
    toolRuns: [],
  };
}

describe("compareCheckResults", () => {
  it("reports no visible delta when nothing changed", () => {
    const before = result([cluster("a", "A", 2)]);
    const after = result([cluster("a", "A", 2)]);

    const delta = compareCheckResults(before, after);

    expect(delta.resolved).toEqual([]);
    expect(delta.appeared).toEqual([]);
    expect(delta.persisting).toHaveLength(1);
    expect(delta.persisting[0]?.diagnosticDelta).toBe(0);
    expect(formatRibbonDelta(delta)).toBe("");
  });

  it("reports a resolved root with its collapsed diagnostics", () => {
    const before = result([
      cluster("root", "Broken User type", 1, "src/user.ts"),
      cluster("downstream", "Missing property: User.name", 8, "src/user.ts"),
    ]);
    const after = result([]);

    const delta = compareCheckResults(before, after);

    expect(delta.resolved.map((item) => item.title)).toEqual([
      "Broken User type",
      "Missing property: User.name",
    ]);
    expect(formatRibbonDelta(delta)).toContain(
      "Resolved: Missing property: User.name (8 diagnostics removed)",
    );
  });

  it("reports a newly appeared ribbon", () => {
    const delta = compareCheckResults(
      result([]),
      result([cluster("new", "New failure", 3)]),
    );

    expect(delta.appeared).toHaveLength(1);
    expect(formatRibbonDelta(delta)).toBe("New: New failure (3 diagnostics)");
  });

  it("reports changed diagnostic count for a persisting ribbon", () => {
    const delta = compareCheckResults(
      result([cluster("a", "A", 5)]),
      result([cluster("a", "A", 2)]),
    );

    expect(delta.persisting[0]?.diagnosticDelta).toBe(-3);
    expect(formatRibbonDelta(delta)).toBe("Changed: A (5 -> 2 diagnostics)");
  });

  it("uses category-title-origin fallback when a cluster id changes", () => {
    const delta = compareCheckResults(
      result([cluster("old-id", "A", 3, "src/root.ts")]),
      result([cluster("new-id", "A", 2, "src/root.ts")]),
    );

    expect(delta.resolved).toEqual([]);
    expect(delta.appeared).toEqual([]);
    expect(delta.persisting).toHaveLength(1);
    expect(delta.persisting[0]?.previous.id).toBe("old-id");
    expect(delta.persisting[0]?.current.id).toBe("new-id");
  });

  it("does not fallback-match ribbons with different top origins", () => {
    const delta = compareCheckResults(
      result([cluster("old", "A", 1, "src/a.ts")]),
      result([cluster("new", "A", 1, "src/b.ts")]),
    );

    expect(delta.resolved).toHaveLength(1);
    expect(delta.appeared).toHaveLength(1);
    expect(delta.persisting).toEqual([]);
  });

  it("orders output deterministically by title then id", () => {
    const delta = compareCheckResults(
      result([
        cluster("z", "Zulu", 1),
        cluster("a", "Alpha", 1),
      ]),
      result([
        cluster("n2", "New Zulu", 1),
        cluster("n1", "New Alpha", 1),
      ]),
    );

    expect(delta.resolved.map((item) => item.title)).toEqual(["Alpha", "Zulu"]);
    expect(delta.appeared.map((item) => item.title)).toEqual(["New Alpha", "New Zulu"]);
  });
});
