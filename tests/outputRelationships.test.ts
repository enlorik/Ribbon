import { describe, expect, it } from "vitest";
import { formatCheckOutput } from "../src/core/formatOutput.js";
import { toJsonOutput } from "../src/core/jsonOutput.js";
import type { CheckResult, CauseCluster, ProjectInfo } from "../src/core/types.js";

const project: ProjectInfo = {
  root: "/project",
  packageManager: "npm",
  hasTsconfig: true,
  hasEslintConfig: false,
  scripts: {},
  git: { isRepo: true, changedFiles: [] },
};

function cluster(id: string, title: string): CauseCluster {
  return {
    id,
    title,
    category: "type",
    severity: "error",
    diagnostics: [
      {
        id: id + "-diagnostic",
        source: "typescript",
        severity: "error",
        category: "type",
        file: "src/app.ts",
        message: "problem",
        raw: "problem",
      },
    ],
    originCandidates: [
      { file: "src/app.ts", score: 20, reasons: ["fixture"] },
    ],
    confidence: 0.8,
    suggestedFirstAction: "inspect",
    explanation: "fixture",
    evidence: ["fixture"],
  };
}

function result(): CheckResult {
  return {
    project,
    diagnostics: [],
    clusters: [cluster("root", "Root"), cluster("downstream", "Downstream")],
    relationships: [
      {
        upstreamClusterId: "root",
        downstreamClusterId: "downstream",
        score: 80,
        confidence: 0.8,
        reasons: ["fixture"],
      },
    ],
    toolRuns: [],
  };
}

describe("causal relationship output", () => {
  it("shows downstream ribbon numbering in terminal output", () => {
    const output = formatCheckOutput(result(), { color: false, verbose: false });
    expect(output).toContain("2. Downstream");
    expect(output).toContain("likely downstream of ribbon 1");
  });

  it("includes structured relationships in JSON output", () => {
    const parsed = JSON.parse(toJsonOutput(result(), false));
    expect(parsed.relationships).toEqual([
      expect.objectContaining({
        upstreamClusterId: "root",
        downstreamClusterId: "downstream",
        score: 80,
      }),
    ]);
  });
});
