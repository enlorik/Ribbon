import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clusterCauseRibbons } from "../src/core/cluster.js";
import {
  evaluateClusters,
  stableClusterSignature,
  summarizeEvaluations,
  type EvaluationResult,
} from "../src/eval/evaluate.js";
import { buildProjectIndex } from "../src/project/projectIndex.js";
import type { ProjectInfo } from "../src/core/types.js";
import { evalCorpus, type EvalCorpusCase } from "./eval/corpus.js";

interface RunResult {
  name: string;
  evaluation: EvaluationResult;
}

function writeFixtureFile(root: string, relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, content);
}

function runFixture(fixture: EvalCorpusCase): RunResult {
  const root = mkdtempSync(path.join(os.tmpdir(), "ribbon-eval-"));

  try {
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: fixture.name }));
    const tsconfigPath = path.join(root, "tsconfig.json");
    writeFileSync(tsconfigPath, fixture.tsconfig ?? JSON.stringify({ compilerOptions: {} }, null, 2));

    for (const [relativePath, content] of Object.entries(fixture.files)) {
      writeFixtureFile(root, relativePath, content);
    }

    const project: ProjectInfo = {
      root,
      packageJsonPath: path.join(root, "package.json"),
      packageManager: "npm",
      hasTsconfig: true,
      tsconfigPath,
      hasEslintConfig: false,
      scripts: {},
      git: { isRepo: true, changedFiles: [] },
    };

    const projectIndex = buildProjectIndex(root, 2000, tsconfigPath);
    const first = clusterCauseRibbons(fixture.diagnostics, project, {
      maxFiles: 2000,
      projectIndex,
    });
    const second = clusterCauseRibbons(fixture.diagnostics, project, {
      maxFiles: 2000,
      projectIndex,
    });
    const deterministic = stableClusterSignature(first) === stableClusterSignature(second);

    return {
      name: fixture.name,
      evaluation: evaluateClusters(first, fixture.expectedCauses, deterministic),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("root-cause evaluation corpus", () => {
  it("records the current deterministic baseline", () => {
    const runs = evalCorpus.map(runFixture);
    const summary = summarizeEvaluations(runs.map((run) => run.evaluation));

    expect(evalCorpus).toHaveLength(5);
    expect(summary.expectedCauseCount).toBe(6);
    expect(summary.matchedCauseCount).toBe(6);
    expect(summary.diagnosticCount).toBe(8);
    expect(summary.ribbonCount).toBe(6);
    expect(summary.compressionRatio).toBeCloseTo(8 / 6);
    expect(summary.top1Hits).toBe(5);
    expect(summary.top3Hits).toBe(6);
    expect(summary.top1RootAccuracy).toBeCloseTo(5 / 6);
    expect(summary.top3RootAccuracy).toBe(1);
    expect(summary.falseGroupedClusters).toBe(0);
    expect(summary.splitCauses).toBe(0);
    expect(summary.deterministic).toBe(true);
  });

  it("keeps the known general-wildcard alias gap visible rather than hiding it", () => {
    const run = runFixture(
      evalCorpus.find((fixture) => fixture.name === "known wildcard alias limitation")!,
    );
    const cause = run.evaluation.causes[0];

    expect(cause?.top1Hit).toBe(false);
    expect(cause?.top3Hit).toBe(true);
  });

  it("does not false-group the multi-cause fixture", () => {
    const run = runFixture(
      evalCorpus.find((fixture) => fixture.name === "two independent missing properties")!,
    );

    expect(run.evaluation.metrics.expectedCauseCount).toBe(2);
    expect(run.evaluation.metrics.ribbonCount).toBe(2);
    expect(run.evaluation.metrics.falseGroupedClusters).toBe(0);
    expect(run.evaluation.metrics.splitCauses).toBe(0);
  });
});
