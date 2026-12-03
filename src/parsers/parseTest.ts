import { makeDiagnosticId } from "../core/ids.js";
import type { DiagnosticStackFrame, NormalizedDiagnostic } from "../core/types.js";

interface FailureBlock {
  testFile?: string;
  testName?: string;
  lines: string[];
}

const ANSI_RE = /\u001b\[[0-9;]*m/g;

export function parseTestOutput(output: string): NormalizedDiagnostic[] {
  if (!output.trim()) return [];

  const blocks = collectFailureBlocks(output);
  const diagnostics: NormalizedDiagnostic[] = [];

  for (const block of blocks) {
    const frames = block.lines
      .map(parseStackFrame)
      .filter((frame): frame is DiagnosticStackFrame => frame !== undefined);

    const usefulFrames = frames.filter((frame) => !isIgnoredFrame(frame.file));
    const implementationFrame =
      usefulFrames.find((frame) => !isTestFile(frame.file)) ?? usefulFrames[0];

    const message = extractAssertionMessage(block.lines) ?? "Test failed";
    const expected = extractLabeledValue(block.lines, "Expected");
    const received = extractLabeledValue(block.lines, "Received");
    const testFile = block.testFile ?? usefulFrames.find((frame) => isTestFile(frame.file))?.file;
    const relatedFiles = uniqueStrings([
      ...(testFile ? [testFile] : []),
      ...usefulFrames.map((frame) => frame.file),
    ]);

    const diagnostic: NormalizedDiagnostic = {
      id: makeDiagnosticId(
        "test",
        diagnostics.length,
        [block.testName ?? "", implementationFrame?.file ?? testFile ?? "", message].join(":"),
      ),
      source: "test",
      severity: "error",
      category: "test",
      message,
      raw: block.lines.join("\n"),
    };

    if (implementationFrame?.file) {
      diagnostic.file = implementationFrame.file;
      if (implementationFrame.line !== undefined) diagnostic.line = implementationFrame.line;
      if (implementationFrame.column !== undefined) diagnostic.column = implementationFrame.column;
      if (implementationFrame.functionName) diagnostic.symbol = implementationFrame.functionName;
    } else if (testFile) {
      diagnostic.file = testFile;
    }

    if (block.testName) diagnostic.testName = block.testName;
    if (expected !== undefined) diagnostic.expected = expected;
    if (received !== undefined) diagnostic.received = received;
    if (usefulFrames.length > 0) diagnostic.stackFrames = usefulFrames;
    if (relatedFiles.length > 0) diagnostic.relatedFiles = relatedFiles;

    diagnostics.push(diagnostic);
  }

  return diagnostics;
}

function collectFailureBlocks(output: string): FailureBlock[] {
  const blocks: FailureBlock[] = [];
  let active: FailureBlock | undefined;
  let currentTestFile: string | undefined;

  const finish = (): void => {
    if (active) {
      blocks.push(active);
      active = undefined;
    }
  };

  for (const rawLine of output.split(/\r?\n/)) {
    const line = clean(rawLine);
    const fail = line.match(/^\s*FAIL\s+(.+?)\s*$/);
    if (fail?.[1]) {
      finish();
      const parts = fail[1].split(/\s+>\s+/);
      currentTestFile = parts[0]?.trim();
      if (parts.length > 1) {
        active = {
          ...(currentTestFile ? { testFile: currentTestFile } : {}),
          testName: parts.slice(1).join(" > ").trim(),
          lines: [line],
        };
      }
      continue;
    }

    const jestBullet = line.match(/^\s*●\s+(.+?)\s*$/);
    const vitestBullet = line.match(/^\s*[×✕]\s+(.+?)\s*$/);
    const bulletName = jestBullet?.[1] ?? vitestBullet?.[1];
    if (bulletName) {
      finish();
      active = {
        ...(currentTestFile ? { testFile: currentTestFile } : {}),
        testName: bulletName.replace(/\s+›\s+/g, " > ").trim(),
        lines: [line],
      };
      continue;
    }

    if (active) active.lines.push(line);
  }

  finish();
  return blocks;
}

function parseStackFrame(line: string): DiagnosticStackFrame | undefined {
  const cleaned = clean(line).trim();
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

function extractAssertionMessage(lines: readonly string[]): string | undefined {
  for (const raw of lines) {
    const line = clean(raw).trim();
    if (
      /^(AssertionError|Error|TypeError|ReferenceError|RangeError|expect\()/i.test(line)
    ) {
      return line.replace(/^AssertionError:\s*/i, "");
    }
  }

  return lines
    .map((line) => clean(line).trim())
    .find(
      (line) =>
        line.length > 0 &&
        !/^FAIL\b/.test(line) &&
        !/^●/.test(line) &&
        !/^[×✕]/.test(line) &&
        !/^❯/.test(line) &&
        !/^at\s/.test(line) &&
        !/^(Expected|Received):/i.test(line),
    );
}

function extractLabeledValue(lines: readonly string[], label: string): string | undefined {
  const re = new RegExp("^\\s*" + label + ":\\s*(.+?)\\s*$", "i");
  for (const line of lines) {
    const value = clean(line).match(re)?.[1];
    if (value) return value;
  }
  return undefined;
}

function isIgnoredFrame(file: string): boolean {
  const normalized = file.replace(/\\/g, "/");
  return (
    normalized.includes("/node_modules/") ||
    normalized.startsWith("node_modules/") ||
    normalized.startsWith("node:") ||
    normalized.startsWith("internal/") ||
    normalized.includes("/internal/")
  );
}

function isTestFile(file: string): boolean {
  const normalized = file.replace(/\\/g, "/");
  return (
    /(^|\/)(__tests__|tests?|spec)(\/|$)/i.test(normalized) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/i.test(normalized)
  );
}

function normalizeFrameFile(file: string): string {
  return file.trim().replace(/^file:\/\//, "");
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function clean(value: string): string {
  return value.replace(ANSI_RE, "");
}
