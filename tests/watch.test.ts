import { describe, expect, it } from "vitest";
import { runWatch, shouldReactToChange } from "../src/commands/watch.js";
import type { CheckResult, ProjectInfo } from "../src/core/types.js";

const project: ProjectInfo = {
  root: "/project",
  packageManager: "npm",
  hasTsconfig: true,
  hasEslintConfig: false,
  scripts: {},
  git: { isRepo: true, changedFiles: [] },
};

function result(): CheckResult {
  return {
    project,
    diagnostics: [
      {
        id: "d",
        source: "typescript",
        severity: "error",
        category: "type",
        file: "src/app.ts",
        message: "problem",
        raw: "problem",
      },
    ],
    clusters: [
      {
        id: "c",
        title: "Type mismatch: TS2322",
        category: "type",
        severity: "error",
        diagnostics: [
          {
            id: "d",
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
        confidence: 0.5,
        suggestedFirstAction: "inspect",
        explanation: "fixture",
        evidence: ["fixture"],
      },
    ],
    relationships: [],
    toolRuns: [],
  };
}

describe("shouldReactToChange", () => {
  it("accepts relevant source and configuration files", () => {
    expect(shouldReactToChange("src/app.ts")).toBe(true);
    expect(shouldReactToChange("src/view.tsx")).toBe(true);
    expect(shouldReactToChange("package.json")).toBe(true);
    expect(shouldReactToChange("tsconfig.json")).toBe(true);
    expect(shouldReactToChange("eslint.config.js")).toBe(true);
  });

  it("ignores build/cache/dependency paths and unrelated files", () => {
    expect(shouldReactToChange("node_modules/pkg/index.js")).toBe(false);
    expect(shouldReactToChange("dist/app.js")).toBe(false);
    expect(shouldReactToChange("coverage/report.json")).toBe(false);
    expect(shouldReactToChange(".git/index")).toBe(false);
    expect(shouldReactToChange("notes.md")).toBe(false);
  });

  it("treats missing filename as relevant because fs.watch may omit it", () => {
    expect(shouldReactToChange(undefined)).toBe(true);
  });
});

describe("runWatch --once", () => {
  it("prints the initial full result without starting a watcher", async () => {
    let output = "";
    let watcherCreated = false;

    const code = await runWatch(
      { once: true, noColor: true },
      {
        collect: async () => ({ result: result(), exitCode: 1 }),
        createWatcher: () => {
          watcherCreated = true;
          return { close() {} };
        },
        writeStdout: (value) => {
          output += value;
        },
        writeStderr: () => {},
      },
    );

    expect(code).toBe(1);
    expect(watcherCreated).toBe(false);
    expect(output).toContain("Ribbon watch");
    expect(output).toContain("Type mismatch: TS2322");
  });

  it("closes cleanly and returns 2 on asynchronous watcher errors", async () => {
    let onError: ((error: Error) => void) | undefined;
    let closed = false;
    let stderr = "";

    const promise = runWatch(
      { noColor: true },
      {
        collect: async () => ({ result: result(), exitCode: 1 }),
        createWatcher: () => ({
          close() {
            closed = true;
          },
          onError(handler) {
            onError = handler;
          },
        }),
        writeStdout: () => {},
        writeStderr: (value) => {
          stderr += value;
        },
      },
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(onError).toBeDefined();
    onError!(new Error("watch broke"));

    await expect(promise).resolves.toBe(2);
    expect(closed).toBe(true);
    expect(stderr).toContain("filesystem error");
    expect(stderr).toContain("watch broke");
  });

  it("returns 2 when the initial structured check throws", async () => {
    let error = "";

    const code = await runWatch(
      { once: true },
      {
        collect: async () => {
          throw new Error("boom");
        },
        writeStdout: () => {},
        writeStderr: (value) => {
          error += value;
        },
      },
    );

    expect(code).toBe(2);
    expect(error).toContain("initial check");
    expect(error).toContain("boom");
  });
});
