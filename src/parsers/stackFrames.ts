import type { DiagnosticStackFrame } from "../core/types.js";

const ANSI_RE = /\u001b\[[0-9;]*m/g;

export function cleanAnsi(value: string): string {
  return value.replace(ANSI_RE, "");
}

export function parseStackFrame(line: string): DiagnosticStackFrame | undefined {
  const cleaned = cleanAnsi(line).trim();
  let body: string | undefined;
  if (cleaned.startsWith("❯")) {
    body = cleaned.slice(1).trim();
  } else if (cleaned.startsWith("at ")) {
    body = cleaned.slice(3).trim();
  }
  if (!body) return undefined;

  const location = body.match(/^(.*):(\d+):(\d+)\)?$/);
  if (!location?.[1]) return undefined;

  const prefix = location[1].trim();
  const split = splitFramePrefix(prefix);
  const file = normalizeFrameFile(split.file);
  if (!file) return undefined;

  const frame: DiagnosticStackFrame = {
    file,
    line: Number(location[2]),
    column: Number(location[3]),
  };
  if (split.functionName) frame.functionName = split.functionName;
  return frame;
}

export function isDependencyOrInternalFrame(file: string): boolean {
  const normalized = file.replace(/\\/g, "/");
  return (
    normalized.includes("/node_modules/") ||
    normalized.startsWith("node_modules/") ||
    normalized.startsWith("node:") ||
    normalized.startsWith("internal/") ||
    normalized.includes("/internal/")
  );
}

export function isTestFile(file: string): boolean {
  const normalized = file.replace(/\\/g, "/");
  return (
    /(^|\/)(__tests__|tests?|spec)(\/|$)/i.test(normalized) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/i.test(normalized)
  );
}

export function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function splitFramePrefix(prefix: string): { file: string; functionName?: string } {
  const parenIndex = prefix.lastIndexOf(" (");
  if (parenIndex > 0) {
    return {
      functionName: prefix.slice(0, parenIndex).trim(),
      file: prefix.slice(parenIndex + 2).trim(),
    };
  }

  const lastSpace = prefix.lastIndexOf(" ");
  if (lastSpace > 0) {
    const possibleFunction = prefix.slice(0, lastSpace).trim();
    const possibleFile = prefix.slice(lastSpace + 1).replace(/^\(/, "").trim();
    if (looksLikeSourcePath(possibleFile)) {
      return {
        functionName: possibleFunction,
        file: possibleFile,
      };
    }
  }

  return { file: prefix.replace(/^\(/, "").trim() };
}

function looksLikeSourcePath(value: string): boolean {
  const normalized = value.replace(/\\/g, "/");
  return (
    normalized.includes("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    /\.[cm]?[jt]sx?$/.test(normalized)
  );
}

function normalizeFrameFile(file: string): string {
  return file.trim().replace(/^file:\/\//, "");
}
