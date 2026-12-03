import path from "node:path";
import { clusterCauseRibbons } from "../core/cluster.js";
import { inferCauseRelationships, orderClustersByCausality } from "../core/relationships.js";
import { buildProjectIndex } from "../project/projectIndex.js";
import { formatCheckOutput, summarizeToolFailure } from "../core/formatOutput.js";
import { toJsonOutput } from "../core/jsonOutput.js";
import type { CheckResult, DiagnosticSource, NormalizedDiagnostic, ToolRunResult } from "../core/types.js";
import { createDemoDiagnostics } from "../demo/demoDiagnostics.js";
import { parseEslint } from "../parsers/parseEslint.js";
import { parseNpmAudit } from "../parsers/parseNpmAudit.js";
import { parseTsc } from "../parsers/parseTsc.js";
import { detectProject } from "../project/detectProject.js";
import { runLocalTool, runPackageManagerCommand } from "../project/runTools.js";
import { stripAnsi } from "../utils/text.js";

export interface CheckOptions {
  root?: string;
  json?: boolean;
  demo?: boolean;
  ts?: boolean;
  eslint?: boolean;
  audit?: boolean;
  maxFiles?: string;
  noColor?: boolean;
  verbose?: boolean;
}

export interface CollectedCheckResult {
  result: CheckResult;
  exitCode: number;
}

export async function collectCheckResult(
  options: CheckOptions,
): Promise<CollectedCheckResult> {
  const project = await detectProject(options.root);

  let diagnostics: NormalizedDiagnostic[] = [];
  const toolRuns: ToolRunResult[] = [];
  const parsedSources = new Set<DiagnosticSource>();

  if (options.demo) {
    diagnostics = createDemoDiagnostics(Boolean(options.audit));
  } else {
    const enabled = resolveEnabledTools(options, project.hasTsconfig, project.hasEslintConfig);
    const runResults = await collectToolRuns(enabled, project);
    toolRuns.push(...runResults);

    for (const run of runResults) {
      const combined = stripAnsi(run.all || `${run.stdout}\n${run.stderr}`);
      if (run.tool === "typescript" && !run.skipped) {
        const parsed = parseTsc(combined);
        diagnostics.push(
          ...parsed.map((item) => ({
            ...item,
            toolCommand: `${run.command} ${run.args.join(" ")}`,
          })),
        );
        if (parsed.length > 0) parsedSources.add("typescript");
      } else if (run.tool === "eslint" && !run.skipped) {
        const parsed = parseEslint(combined);
        diagnostics.push(
          ...parsed.map((item) => ({
            ...item,
            toolCommand: `${run.command} ${run.args.join(" ")}`,
          })),
        );
        if (parsed.length > 0) parsedSources.add("eslint");
        if (parsed.length === 0 && combined.trim() && options.verbose) {
          diagnostics.push({
            id: `eslint-config-${diagnostics.length}`,
            source: "eslint",
            severity: "warning",
            category: "config",
            message: "ESLint output was not JSON; diagnostics may be incomplete.",
            raw: combined,
            toolCommand: `${run.command} ${run.args.join(" ")}`,
          });
        }
      } else if (run.tool === "npm-audit" && !run.skipped) {
        const parsed = parseNpmAudit(combined);
        diagnostics.push(
          ...parsed.map((item) => ({
            ...item,
            toolCommand: `${run.command} ${run.args.join(" ")}`,
          })),
        );
        if (parsed.length > 0) parsedSources.add("npm-audit");
      }
    }

    if (options.verbose) {
      for (const run of runResults) {
        if (run.skipped) {
          diagnostics.push({
            id: `skip-${run.tool}-${diagnostics.length}`,
            source: run.tool,
            severity: "info",
            category: "config",
            message: summarizeToolFailure(run),
            raw: run.skipReason ?? "skipped",
          });
        }
      }
    }
  }

  const maxFiles = parsePositiveIntOption(options.maxFiles, 2000);
  const projectIndex =
    diagnostics.length > 0
      ? buildProjectIndex(project.root, maxFiles, project.tsconfigPath)
      : undefined;
  const clusterOpts =
    projectIndex !== undefined
      ? { maxFiles, projectIndex }
      : { maxFiles };
  const rawClusters = clusterCauseRibbons(diagnostics, project, clusterOpts);
  const relationships = projectIndex
    ? inferCauseRelationships(rawClusters, projectIndex)
    : [];
  const clusters = orderClustersByCausality(rawClusters, relationships);
  const result: CheckResult = {
    project,
    diagnostics,
    clusters,
    relationships,
    toolRuns,
  };

  const requestedTools = new Set<DiagnosticSource>();
  if (options.ts === true) requestedTools.add("typescript");
  if (options.eslint === true) requestedTools.add("eslint");
  if (options.audit === true) requestedTools.add("npm-audit");

  return {
    result,
    exitCode: resolveCheckExitCode(
      diagnostics,
      toolRuns,
      requestedTools,
      parsedSources,
    ),
  };
}

export async function runCheck(options: CheckOptions): Promise<number> {
  try {
    const collected = await collectCheckResult(options);
    const canColor = !options.noColor && Boolean(process.stdout.isTTY);

    if (options.json) {
      process.stdout.write(
        `${toJsonOutput(collected.result, Boolean(options.verbose))}\n`,
      );
    } else {
      process.stdout.write(
        `${formatCheckOutput(collected.result, {
          color: canColor,
          verbose: Boolean(options.verbose),
        })}\n`,
      );
    }

    return collected.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Ribbon check could not complete: ${message}\n`);
    return 2;
  }
}

async function collectToolRuns(
  enabled: { ts: boolean; eslint: boolean; audit: boolean },
  project: Awaited<ReturnType<typeof detectProject>>,
): Promise<ToolRunResult[]> {
  const runs: ToolRunResult[] = [];

  if (enabled.ts) {
    runs.push(
      await runLocalTool(
        project,
        "typescript",
        "tsc",
        ["--noEmit", "--pretty", "false"],
      ),
    );
  } else {
    runs.push(
      skippedRun(
        "typescript",
        "TypeScript check disabled or tsconfig.json not found.",
      ),
    );
  }

  if (enabled.eslint) {
    runs.push(
      await runLocalTool(project, "eslint", "eslint", [".", "--format", "json"]),
    );
  } else {
    runs.push(
      skippedRun(
        "eslint",
        "ESLint check disabled or ESLint config not found.",
      ),
    );
  }

  if (enabled.audit) {
    if (
      project.packageManager === "npm" &&
      project.lockfile === "package-lock.json"
    ) {
      runs.push(
        await runPackageManagerCommand(project, "npm-audit", ["audit", "--json"]),
      );
    } else {
      runs.push(
        skippedRun(
          "npm-audit",
          "npm audit is only supported for npm with package-lock.json in v1.",
        ),
      );
    }
  }

  return runs;
}

export function parsePositiveIntOption(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

export function resolveEnabledTools(
  options: CheckOptions,
  hasTsconfig: boolean,
  hasEslintConfig: boolean,
): { ts: boolean; eslint: boolean; audit: boolean } {
  const tsFlag = options.ts;
  const eslintFlag = options.eslint;

  let ts: boolean;
  let eslint: boolean;

  if (tsFlag === true && eslintFlag !== true) {
    ts = true;
    eslint = false;
  } else if (eslintFlag === true && tsFlag !== true) {
    ts = false;
    eslint = true;
  } else {
    ts = tsFlag === false ? false : tsFlag === true ? true : hasTsconfig;
    eslint =
      eslintFlag === false
        ? false
        : eslintFlag === true
          ? true
          : hasEslintConfig;
  }

  return {
    ts,
    eslint,
    audit: Boolean(options.audit),
  };
}

function skippedRun(
  tool: "typescript" | "eslint" | "npm-audit",
  reason: string,
): ToolRunResult {
  return {
    tool,
    command: "",
    args: [],
    exitCode: null,
    stdout: "",
    stderr: "",
    all: "",
    skipped: true,
    skipReason: reason,
  };
}

export function resolveRootPath(root: string | undefined): string {
  return path.resolve(root ?? process.cwd());
}

export function resolveCheckExitCode(
  diagnostics: NormalizedDiagnostic[],
  toolRuns: ToolRunResult[],
  requestedTools: ReadonlySet<DiagnosticSource>,
  parsedSources?: ReadonlySet<DiagnosticSource>,
): number {
  const hadRealOutput = (tool: DiagnosticSource): boolean =>
    parsedSources
      ? parsedSources.has(tool)
      : diagnostics.some((diagnostic) => diagnostic.source === tool);

  for (const run of toolRuns) {
    if (run.skipped === true && requestedTools.has(run.tool)) {
      return 2;
    }
    if (
      !run.skipped &&
      run.exitCode !== null &&
      run.exitCode !== 0 &&
      requestedTools.has(run.tool) &&
      !hadRealOutput(run.tool)
    ) {
      return 2;
    }
  }

  const hasActionable = diagnostics.some(
    (diagnostic) =>
      diagnostic.severity === "error" || diagnostic.severity === "warning",
  );
  return hasActionable ? 1 : 0;
}
