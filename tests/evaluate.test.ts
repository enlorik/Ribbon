import { describe, expect, it } from "vitest";
import {
  evaluateClusters,
  stableClusterSignature,
  summarizeEvaluations,
  type ExpectedCause,
} from "../src/eval/evaluate.js";
import type { CauseCluster, NormalizedDiagnostic } from "../src/core/types.js";

function diagnostic(id: string): NormalizedDiagnostic {
  return {
    id,
    source: "typescript",
    severity: "error",
    category: "type",
    message: id,
    raw: id,
  };
}

function cluster(
  id: string,
  diagnosticIds: string[],
  originFiles: string[],
  title = id,
): CauseCluster {
  return {
    id,
    title,
    category: "type",
    severity: "error",
    diagnostics: diagnosticIds.map(diagnostic),
    originCandidates: originFiles.map((file, index) => ({
      file,
      score: 100 - index,
      reasons: ["fixture"],
    })),
    confidence: 0.9,
    suggestedFirstAction: "inspect",
    explanation: "fixture",
    evidence: ["fixture"],
  };
}

describe("evaluateClusters", () => {
  it("computes root accuracy and compression", () => {
    const clusters = [
      cluster("a", ["a1", "a2"], ["src/root-a.ts", "src/other.ts"], "A"),
      cluster("b", ["b1"], ["src/wrong.ts", "src/root-b.ts"], "B"),
    ];
    const expected: ExpectedCause[] = [
      {
        id: "cause-a",
        diagnosticIds: ["a1", "a2"],
        rootFile: "src/root-a.ts",
        expectedTitle: "A",
      },
      {
        id: "cause-b",
        diagnosticIds: ["b1"],
        rootFile: "src/root-b.ts",
        expectedTitle: "B",
      },
    ];

    const result = evaluateClusters(clusters, expected);

    expect(result.metrics.expectedCauseCount).toBe(2);
    expect(result.metrics.matchedCauseCount).toBe(2);
    expect(result.metrics.top1Hits).toBe(1);
    expect(result.metrics.top3Hits).toBe(2);
    expect(result.metrics.top1RootAccuracy).toBe(0.5);
    expect(result.metrics.top3RootAccuracy).toBe(1);
    expect(result.metrics.diagnosticCount).toBe(3);
    expect(result.metrics.ribbonCount).toBe(2);
    expect(result.metrics.compressionRatio).toBe(1.5);
    expect(result.metrics.falseGroupedClusters).toBe(0);
    expect(result.metrics.splitCauses).toBe(0);
    expect(result.causes.every((cause) => cause.titleMatches === true)).toBe(true);
  });

  it("detects false grouping and split causes", () => {
    const clusters = [
      cluster("mixed", ["a1", "b1"], ["src/a.ts"]),
      cluster("a-rest", ["a2"], ["src/a.ts"]),
    ];
    const expected: ExpectedCause[] = [
      { id: "a", diagnosticIds: ["a1", "a2"], rootFile: "src/a.ts" },
      { id: "b", diagnosticIds: ["b1"], rootFile: "src/b.ts" },
    ];

    const result = evaluateClusters(clusters, expected);

    expect(result.metrics.falseGroupedClusters).toBe(1);
    expect(result.metrics.falseGroupingRate).toBe(0.5);
    expect(result.metrics.splitCauses).toBe(1);
    expect(result.causes.find((cause) => cause.causeId === "a")?.matched).toBe(false);
    expect(result.causes.find((cause) => cause.causeId === "a")?.split).toBe(true);
  });

  it("counts unexpected relationships when a labeled cause is split", () => {
    const clusters = [
      cluster("a-part-1", ["a1"], ["src/a.ts"]),
      cluster("a-part-2", ["a2"], ["src/a.ts"]),
      cluster("b", ["b1"], ["src/b.ts"]),
    ];
    const expected: ExpectedCause[] = [
      { id: "a", diagnosticIds: ["a1", "a2"], rootFile: "src/a.ts" },
      { id: "b", diagnosticIds: ["b1"], rootFile: "src/b.ts" },
    ];

    const result = evaluateClusters(
      clusters,
      expected,
      true,
      [
        {
          upstreamClusterId: "a-part-2",
          downstreamClusterId: "b",
          score: 80,
          confidence: 0.8,
          reasons: ["fixture"],
        },
      ],
      [],
    );

    expect(result.metrics.splitCauses).toBe(1);
    expect(result.metrics.unexpectedRelationships).toBe(1);
  });

  it("produces stable signatures for equal cluster output", () => {
    const clusters = [cluster("a", ["a1"], ["src/a.ts"])];
    expect(stableClusterSignature(clusters)).toBe(stableClusterSignature(clusters));
  });

  it("summarizes counts instead of averaging per-case percentages", () => {
    const first = evaluateClusters(
      [cluster("a", ["a1"], ["src/a.ts"])],
      [{ id: "a", diagnosticIds: ["a1"], rootFile: "src/a.ts" }],
    );
    const second = evaluateClusters(
      [cluster("b", ["b1"], ["src/wrong.ts", "src/b.ts"])],
      [{ id: "b", diagnosticIds: ["b1"], rootFile: "src/b.ts" }],
    );

    const summary = summarizeEvaluations([first, second]);

    expect(summary.expectedCauseCount).toBe(2);
    expect(summary.top1Hits).toBe(1);
    expect(summary.top3Hits).toBe(2);
    expect(summary.top1RootAccuracy).toBe(0.5);
    expect(summary.top3RootAccuracy).toBe(1);
  });
});
