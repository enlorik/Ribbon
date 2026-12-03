import path from "node:path";
import { readTextFile } from "../utils/fs.js";
import { normalizeSlashes } from "../utils/paths.js";
import { discoverProjectFiles } from "../project/discoverFiles.js";
import { buildImportGraph, isReachable } from "../project/importGraph.js";
import type { IndexedProjectFile, ProjectIndex } from "../project/projectIndex.js";
import { readTsconfigCompilerOptions } from "../project/tsconfigCompiler.js";
import { readTsconfigPaths, resolveTsconfigAlias } from "../project/tsconfigPaths.js";
import type { CauseCluster, OriginCandidate, ProjectInfo } from "./types.js";

export interface RankOptions {
  maxFiles: number;
  projectIndex?: ProjectIndex | undefined;
}

export function rankOriginCandidates(
  cluster: { diagnostics: CauseCluster["diagnostics"]; anchor?: CauseCluster["anchor"]; category: CauseCluster["category"] },
  projectRoot: string,
  projectInfo?: ProjectInfo,
  options: RankOptions = { maxFiles: 2000 },
): OriginCandidate[] {
  const scores = new Map<string, { score: number; reasons: Set<string> }>();
  const changed = new Set(projectInfo?.git?.changedFiles ?? []);

  const indexedFiles = resolveIndexedFiles(projectRoot, options);
  const normalizedFileSet = new Set(indexedFiles.map((f) => f.relativePath));

  const tsconfigPathsData = options.projectIndex !== undefined
    ? options.projectIndex.tsconfigPaths
    : (projectInfo?.tsconfigPath ? readTsconfigPaths(projectInfo.tsconfigPath) : undefined);
  const compilerOptions = options.projectIndex !== undefined
    ? options.projectIndex.compilerOptions
    : (projectInfo?.tsconfigPath ? readTsconfigCompilerOptions(projectInfo.tsconfigPath) : undefined);

  const add = (file: string, points: number, reason: string): void => {
    const normalized = toCandidatePath(projectRoot, file);
    const entry = scores.get(normalized) ?? { score: 0, reasons: new Set<string>() };
    entry.score += points;
    entry.reasons.add(reason);
    if (/(^|\/)(dist|build)\//.test(normalized) || normalized.endsWith(".min.js")) {
      entry.score -= 3;
      entry.reasons.add("generated file penalty");
    }
    scores.set(normalized, entry);
  };

  for (const diagnostic of cluster.diagnostics) {
    if (diagnostic.file) {
      add(path.resolve(projectRoot, diagnostic.file), 20, "direct diagnostic location");
    }
  }

  if (cluster.anchor?.file) {
    add(path.resolve(projectRoot, cluster.anchor.file), 12, "anchor file");
  }

  for (const changedFile of changed) {
    add(path.resolve(projectRoot, changedFile), 10, "git changed file");
  }

  if (cluster.category === "missing-module") {
    if (projectInfo?.tsconfigPath) {
      add(projectInfo.tsconfigPath, 12, "path alias configuration candidate");
    }
    if (projectInfo?.packageJsonPath) {
      add(projectInfo.packageJsonPath, 5, "dependency/import configuration candidate");
    }
  }

  if (cluster.category === "security" && projectInfo?.packageJsonPath) {
    add(projectInfo.packageJsonPath, 5, "dependency manifest");
    if (projectInfo.lockfile) {
      add(path.join(projectRoot, projectInfo.lockfile), 5, "lockfile");
    }
  }

  const symbol = cluster.anchor?.symbol;
  const typeName = cluster.anchor?.typeName;

  const missingModuleAliasBases: string[] = [];
  let usedTsconfigPaths = false;

  if (cluster.category === "missing-module" && symbol) {
    if (tsconfigPathsData) {
      const aliased = resolveTsconfigAlias(symbol, tsconfigPathsData);
      if (aliased.length > 0) {
        missingModuleAliasBases.push(...aliased);
        usedTsconfigPaths = true;
      }
    }

    if (!usedTsconfigPaths && symbol.startsWith("@/")) {
      missingModuleAliasBases.push(`src/${symbol.slice(2)}`);
    }

    for (const base of missingModuleAliasBases) {
      for (const candidate of expandWithExtensions(base)) {
        if (normalizedFileSet.has(candidate)) {
          add(
            path.join(projectRoot, candidate),
            36,
            usedTsconfigPaths ? "tsconfig path alias candidate" : "exact missing module path candidate",
          );
        }
      }
    }
  }

  for (const indexedFile of indexedFiles) {
    const { absolutePath: file, text } = indexedFile;
    if (!text) {
      continue;
    }

    if (typeName) {
      const typePattern = new RegExp(`\\b(interface|type|class)\\s+${escapeRegExp(typeName)}\\b`);
      if (typePattern.test(text)) {
        add(file, 40, `contains type ${typeName}`);
      }
      if (symbol && text.includes(symbol)) {
        add(file, 3, `mentions symbol ${symbol}`);
      }
    }

    if (symbol && !typeName) {
      const symbolPattern = new RegExp(
        `\\b(export\\s+)?(function|const|let|var|class|interface|type)\\s+${escapeRegExp(symbol)}\\b`,
      );
      if (symbolPattern.test(text)) {
        add(file, 40, `defines symbol ${symbol}`);
      }
      if (text.includes(symbol)) {
        add(file, 5, `mentions symbol ${symbol}`);
      }
    }

    if (cluster.category === "missing-module" && missingModuleAliasBases.length > 0) {
      for (const base of missingModuleAliasBases) {
        if (normalizeSlashes(file).includes(base)) {
          add(file, 10, "path resembles missing module import");
          break;
        }
      }
    }
  }

  if (typeName !== undefined || (symbol !== undefined && !typeName)) {
    const graph = options.projectIndex?.importGraph ?? buildImportGraph(
      indexedFiles,
      compilerOptions ? { projectRoot, compilerOptions } : { projectRoot },
    );

    const diagRelPaths = cluster.diagnostics
      .filter((d) => d.file)
      .map((d) => toCandidatePath(projectRoot, path.resolve(projectRoot, d.file!)));

    for (const [relativePath, entry] of [...scores.entries()]) {
      const isDefCandidate =
        (typeName !== undefined && entry.reasons.has(`contains type ${typeName}`)) ||
        (symbol !== undefined && !typeName && entry.reasons.has(`defines symbol ${symbol}`));
      if (!isDefCandidate) continue;
      for (const diagFile of diagRelPaths) {
        if (isReachable(graph, diagFile, relativePath)) {
          add(path.join(projectRoot, relativePath), 15, "reachable from diagnostic file");
          break;
        }
      }
    }
  }

  return [...scores.entries()]
    .map(([file, value]) => ({
      file,
      score: value.score,
      reasons: [...value.reasons],
    }))
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, 5);
}

function resolveIndexedFiles(projectRoot: string, options: RankOptions): IndexedProjectFile[] {
  if (options.projectIndex) {
    return options.projectIndex.files;
  }
  const absolutePaths = discoverProjectFiles(projectRoot, options.maxFiles);
  return absolutePaths.map((absolutePath) => {
    const text = readTextFile(absolutePath) ?? "";
    const relativePath = normalizeSlashes(path.relative(projectRoot, absolutePath));
    const generated =
      /(^|\/)(dist|build)\//.test(relativePath) || relativePath.endsWith(".min.js");
    return { absolutePath, relativePath, text, generated };
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toCandidatePath(projectRoot: string, file: string): string {
  const relative = path.relative(projectRoot, file);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    return normalizeSlashes(relative);
  }
  return normalizeSlashes(file);
}

function expandWithExtensions(base: string): string[] {
  const b = normalizeSlashes(base);
  return [
    `${b}.ts`,
    `${b}.tsx`,
    `${b}.js`,
    `${b}.jsx`,
    `${b}/index.ts`,
    `${b}/index.tsx`,
    `${b}/index.js`,
    `${b}/index.jsx`,
  ];
}
