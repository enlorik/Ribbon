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
  const cleaned = clean(line);
  const vitest = cleaned.match(/^\s*❯\s+(?:(.*?)\s+\()?(.+):(\d+):(\d+)\)?\s*$/);
  const jest = cleaned.match(/^\s*at\s+(?:(.*?)\s+\()?(.+):(\d+):(\d+)\)?\s*$/);
  const match = vitest ?? jest;
  if (!match) return undefined;

  const file = normalizeFrameFile(match[2] ?? "");
  if (!file) return undefined;

  const frame: DiagnosticStackFrame = {
    file,
    line: Number(match[3]),
    column: Number(match[4]),
  };
  const functionName = match[1]?.trim();
  if (functionName) frame.functionName = functionName;
  return frame;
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
