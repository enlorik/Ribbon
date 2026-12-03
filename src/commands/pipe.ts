import { clusterCauseRibbons } from "../core/cluster.js";
import { inferCauseRelationships, orderClustersByCausality } from "../core/relationships.js";
import { buildProjectIndex } from "../project/projectIndex.js";
import { formatCheckOutput } from "../core/formatOutput.js";
import { toJsonOutput } from "../core/jsonOutput.js";
import type { CheckResult, DiagnosticSource, NormalizedDiagnostic } from "../core/types.js";
import { parseEslint } from "../parsers/parseEslint.js";
import { parseNpmAudit } from "../parsers/parseNpmAudit.js";
import { parseUnknownPipeOutput } from "../parsers/parsePipe.js";
import { parseTsc } from "../parsers/parseTsc.js";
import { parseTestOutput } from "../parsers/parseTest.js";
import { parseRuntimeOutput } from "../parsers/parseRuntime.js";
import { detectProject } from "../project/detectProject.js";

export interface PipeOptions {
  root?: string;
  tool?: "tsc" | "eslint" | "audit" | "test" | "runtime" | "unknown";
  json?: boolean;
  noColor?: boolean;
  verbose?: boolean;
}

export async function runPipe(options: PipeOptions): Promise<number> {
  const input = await readStdin();
  const project = await detectProject(options.root);
  const diagnostics = parsePipeInput(input, options.tool ?? "unknown");
  const projectIndex = diagnostics.length > 0
    ? buildProjectIndex(project.root, 2000, project.tsconfigPath)
    : undefined;
  const clusterOpts = projectIndex !== undefined ? { projectIndex } : {};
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
    toolRuns: [],
  };

  if (options.json) {
    process.stdout.write(`${toJsonOutput(result, Boolean(options.verbose))}\n`);
  } else {
    process.stdout.write(
      `${formatCheckOutput(result, {
        color: !options.noColor && Boolean(process.stdout.isTTY),
        verbose: Boolean(options.verbose),
      })}\n`,
    );
  }

  const hasActionable = diagnostics.some((d) => d.severity === "error" || d.severity === "warning");
  return hasActionable ? 1 : 0;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parsePipeInput(input: string, tool: PipeOptions["tool"]): NormalizedDiagnostic[] {
  if (tool === "tsc") {
    return parseTsc(input);
  }
  if (tool === "eslint") {
    return parseEslint(input);
  }
  if (tool === "audit") {
    return parseNpmAudit(input);
  }
  if (tool === "test") {
    return parseTestOutput(input);
  }
  if (tool === "runtime") {
    return parseRuntimeOutput(input);
  }

  const tscLike = parseTsc(input);
  if (tscLike.length > 0) {
    return tscLike;
  }

  return parseUnknownPipeOutput(input).map((item) => ({ ...item, source: "pipe" as DiagnosticSource }));
}
