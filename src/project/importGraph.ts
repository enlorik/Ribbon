import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { normalizeSlashes } from "../utils/paths.js";
import type { TsconfigPathsData } from "./tsconfigPaths.js";

export interface ImportGraph {
  outgoing: Map<string, Set<string>>;
}

export interface ImportGraphOptions {
  projectRoot?: string;
  compilerOptions?: ts.CompilerOptions;
}

interface GraphFile {
  relativePath: string;
  text: string;
}

interface StaticModuleSpecifier {
  text: string;
  mode: ts.ModuleKind.ESNext | ts.ModuleKind.CommonJS | undefined;
}

export function buildImportGraph(
  files: ReadonlyArray<GraphFile>,
  options: ImportGraphOptions | TsconfigPathsData = {},
): ImportGraph {
  const normalizedOptions = normalizeGraphOptions(options);
  const projectRoot = normalizedOptions.projectRoot;
  const compilerOptions: ts.CompilerOptions = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    ...normalizedOptions.compilerOptions,
  };

  const byAbsolutePath = new Map<string, GraphFile>();
  const byRelativePath = new Map<string, GraphFile>();
  const indexedDirectories = new Set<string>();
  for (const file of files) {
    const relativePath = normalizeSlashes(file.relativePath);
    const normalized = { ...file, relativePath };
    const absolutePath = normalizeAbsolute(path.resolve(projectRoot, relativePath));
    byRelativePath.set(relativePath, normalized);
    byAbsolutePath.set(absolutePath, normalized);

    let directory = normalizeAbsolute(path.dirname(absolutePath));
    while (directory.startsWith(normalizeAbsolute(projectRoot))) {
      indexedDirectories.add(directory);
      const parent = normalizeAbsolute(path.dirname(directory));
      if (parent === directory) break;
      directory = parent;
    }
  }

  const host: ts.ModuleResolutionHost = {
    fileExists(fileName) {
      return byAbsolutePath.has(normalizeAbsolute(fileName)) || ts.sys.fileExists(fileName);
    },
    readFile(fileName) {
      return byAbsolutePath.get(normalizeAbsolute(fileName))?.text ?? ts.sys.readFile(fileName);
    },
    directoryExists(directoryName) {
      const normalized = normalizeAbsolute(directoryName);
      return indexedDirectories.has(normalized) || (ts.sys.directoryExists?.(directoryName) ?? false);
    },
    getCurrentDirectory() {
      return projectRoot;
    },
    getDirectories(directoryName) {
      return ts.sys.getDirectories?.(directoryName) ?? [];
    },
    realpath(fileName) {
      const normalized = normalizeAbsolute(fileName);
      if (byAbsolutePath.has(normalized)) {
        return normalized;
      }
      return ts.sys.realpath?.(fileName) ?? fileName;
    },
  };

  const outgoing = new Map<string, Set<string>>();

  for (const file of [...byRelativePath.values()].sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath),
  )) {
    const edges = new Set<string>();
    const containingFile = path.resolve(projectRoot, file.relativePath);
    const impliedNodeFormat = ts.getImpliedNodeFormatForFile(
      containingFile,
      undefined,
      host,
      compilerOptions,
    );
    const sourceFileOptions: ts.CreateSourceFileOptions =
      impliedNodeFormat === undefined
        ? { languageVersion: ts.ScriptTarget.Latest }
        : { languageVersion: ts.ScriptTarget.Latest, impliedNodeFormat };
    const sourceFile = ts.createSourceFile(
      containingFile,
      file.text,
      sourceFileOptions,
      true,
      scriptKindFor(file.relativePath),
    );

    for (const specifier of collectStaticModuleSpecifiers(sourceFile, compilerOptions)) {
      const resolved = ts.resolveModuleName(
        specifier.text,
        containingFile,
        compilerOptions,
        host,
        undefined,
        undefined,
        specifier.mode,
      ).resolvedModule;

      const indexedTarget = resolved
        ? byAbsolutePath.get(normalizeAbsolute(resolved.resolvedFileName))
        : undefined;

      if (indexedTarget) {
        edges.add(indexedTarget.relativePath);
        continue;
      }

      const fallback = fallbackRelativeResolution(
        specifier.text,
        file.relativePath,
        byRelativePath,
      );
      if (fallback) {
        edges.add(fallback);
      }
    }

    outgoing.set(file.relativePath, new Set([...edges].sort()));
  }

  return { outgoing };
}

export function isReachable(
  graph: ImportGraph,
  fromFile: string,
  targetFile: string,
): boolean {
  if (fromFile === targetFile) return true;

  const visited = new Set<string>();
  const queue: string[] = [fromFile];

  while (queue.length > 0) {
    const file = queue.shift();
    if (!file || visited.has(file)) continue;
    visited.add(file);

    const neighbors = [...(graph.outgoing.get(file) ?? [])].sort();
    for (const neighbor of neighbors) {
      if (neighbor === targetFile) return true;
      if (!visited.has(neighbor)) {
        queue.push(neighbor);
      }
    }
  }

  return false;
}

function collectStaticModuleSpecifiers(
  sourceFile: ts.SourceFile,
  compilerOptions: ts.CompilerOptions,
): StaticModuleSpecifier[] {
  const specifiers = new Map<string, StaticModuleSpecifier>();

  const add = (usage: ts.StringLiteralLike): void => {
    const mode = ts.getModeForUsageLocation(sourceFile, usage, compilerOptions);
    specifiers.set(`${mode ?? "default"}:${usage.text}`, {
      text: usage.text,
      mode,
    });
  };

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      add(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length === 1
    ) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) {
        add(argument);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return [...specifiers.values()].sort(
    (a, b) => a.text.localeCompare(b.text) || (a.mode ?? 0) - (b.mode ?? 0),
  );
}

function fallbackRelativeResolution(
  specifier: string,
  fromFile: string,
  files: ReadonlyMap<string, GraphFile>,
): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    return undefined;
  }

  const fromDir = path.posix.dirname(normalizeSlashes(fromFile));
  const joined = normalizeSlashes(path.posix.normalize(path.posix.join(fromDir, specifier)));

  const candidates = [
    joined,
    stripRuntimeExtension(joined),
  ].flatMap((base) => [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.d.ts`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.d.ts`,
    `${base}/index.mts`,
    `${base}/index.cts`,
    `${base}/index.js`,
    `${base}/index.jsx`,
    `${base}/index.mjs`,
    `${base}/index.cjs`,
  ]);

  for (const candidate of candidates) {
    if (files.has(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

function stripRuntimeExtension(value: string): string {
  return value.replace(/\.(?:mjs|cjs|js|jsx)$/, "");
}

function scriptKindFor(fileName: string): ts.ScriptKind {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function normalizeAbsolute(fileName: string): string {
  return normalizeSlashes(path.resolve(fileName));
}


function normalizeGraphOptions(
  options: ImportGraphOptions | TsconfigPathsData,
): { projectRoot: string; compilerOptions: ts.CompilerOptions } {
  if (isImportGraphOptions(options)) {
    const projectRoot = path.resolve(
      options.projectRoot ?? path.join(os.tmpdir(), "ribbon-virtual-project"),
    );
    return {
      projectRoot,
      compilerOptions: options.compilerOptions ?? {},
    };
  }

  const projectRoot = path.resolve(path.join(os.tmpdir(), "ribbon-virtual-project"));
  const compilerOptions: ts.CompilerOptions = {};
  if (options.baseUrl !== undefined) {
    compilerOptions.baseUrl = path.resolve(projectRoot, options.baseUrl);
  }
  if (options.paths !== undefined) {
    compilerOptions.paths = options.paths;
  }

  return { projectRoot, compilerOptions };
}

function isImportGraphOptions(
  options: ImportGraphOptions | TsconfigPathsData,
): options is ImportGraphOptions {
  return "projectRoot" in options || "compilerOptions" in options;
}
