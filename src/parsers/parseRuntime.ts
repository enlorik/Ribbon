import { makeDiagnosticId } from "../core/ids.js";
import type { DiagnosticStackFrame, NormalizedDiagnostic } from "../core/types.js";
import {
  cleanAnsi,
  isDependencyOrInternalFrame,
  parseStackFrame,
  uniqueStrings,
} from "./stackFrames.js";

const ERROR_HEADER = /^(Error|TypeError|ReferenceError|RangeError|SyntaxError|URIError|EvalError):\s*(.+)$/;
const VITE_HEADER = /^(?:\[vite\]\s*)?Internal server error:\s*(.+)$/i;
const BUILD_LINE = /^(.+):(\d+):(\d+):\s*(?:ERROR|Error):\s*(.+)$/;
const VITE_FILE = /^\s*File:\s*(.+):(\d+):(\d+)\s*$/i;

export function parseRuntimeOutput(output: string): NormalizedDiagnostic[] {
  if (!output.trim()) return [];

  const lines = output.split(/\r?\n/).map(cleanAnsi);
  const diagnostics: NormalizedDiagnostic[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]?.trim() ?? "";
    if (!line) {
      i += 1;
      continue;
    }

    const vite = line.match(VITE_HEADER);
    if (vite?.[1]) {
      const block = [lines[i] ?? ""];
      let file: string | undefined;
      let lineNumber: number | undefined;
      let column: number | undefined;
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        const next = lines[j] ?? "";
        if (next.trim().match(ERROR_HEADER) || next.trim().match(VITE_HEADER)) break;
        if (next.trim().match(BUILD_LINE)) break;
        block.push(next);
        const fileMatch = next.match(VITE_FILE);
        if (fileMatch?.[1]) {
          file = normalizeViteFile(fileMatch[1]);
          lineNumber = Number(fileMatch[2]);
          column = Number(fileMatch[3]);
        }
        if (next.trim() === "" && block.length > 1) {
          const peek = lines[j + 1]?.trim() ?? "";
          if (peek.match(ERROR_HEADER) || peek.match(VITE_HEADER) || peek.match(BUILD_LINE)) {
            j += 1;
            break;
          }
        }
      }

      diagnostics.push(
        makeRuntimeDiagnostic(diagnostics.length, {
          errorType: "ViteError",
          message: vite[1],
          raw: block.join("\n"),
          ...(file ? { file } : {}),
          ...(lineNumber !== undefined ? { line: lineNumber } : {}),
          ...(column !== undefined ? { column } : {}),
        }),
      );
      i = Math.max(j, i + 1);
      continue;
    }

    const build = line.match(BUILD_LINE);
    if (build?.[1]) {
      diagnostics.push(
        makeRuntimeDiagnostic(diagnostics.length, {
          errorType: "BuildError",
          message: build[4] ?? "Build error",
          raw: lines[i] ?? line,
          file: normalizeViteFile(build[1]),
          line: Number(build[2]),
          column: Number(build[3]),
        }),
      );
      i += 1;
      continue;
    }

    const header = line.match(ERROR_HEADER);
    if (header?.[1] && header[2]) {
      const block = [lines[i] ?? ""];
      const frames: DiagnosticStackFrame[] = [];
      let j = i + 1;

      for (; j < lines.length; j += 1) {
        const next = lines[j] ?? "";
        const trimmed = next.trim();
        if (trimmed.match(ERROR_HEADER) || trimmed.match(VITE_HEADER) || trimmed.match(BUILD_LINE)) {
          break;
        }

        const frame = parseStackFrame(next);
        if (frame) {
          frames.push(frame);
          block.push(next);
          continue;
        }

        if (trimmed === "") {
          block.push(next);
          j += 1;
          break;
        }

        if (frames.length > 0) break;
        block.push(next);
      }

      const usefulFrames = frames.filter((frame) => !isDependencyOrInternalFrame(frame.file));
      const origin = usefulFrames[0];
      const relatedFiles = uniqueStrings(usefulFrames.map((frame) => frame.file));

      diagnostics.push(
        makeRuntimeDiagnostic(diagnostics.length, {
          errorType: header[1],
          message: header[2],
          raw: block.join("\n"),
          ...(origin?.file ? { file: origin.file } : {}),
          ...(origin?.line !== undefined ? { line: origin.line } : {}),
          ...(origin?.column !== undefined ? { column: origin.column } : {}),
          ...(origin?.functionName ? { symbol: origin.functionName } : {}),
          ...(usefulFrames.length > 0 ? { stackFrames: usefulFrames } : {}),
          ...(relatedFiles.length > 0 ? { relatedFiles } : {}),
        }),
      );
      i = Math.max(j, i + 1);
      continue;
    }

    i += 1;
  }

  return diagnostics;
}

function makeRuntimeDiagnostic(
  index: number,
  input: Omit<NormalizedDiagnostic, "id" | "source" | "severity" | "category">,
): NormalizedDiagnostic {
  return {
    id: makeDiagnosticId(
      "runtime",
      index,
      [input.errorType ?? "", input.file ?? "", input.symbol ?? "", input.message].join(":"),
    ),
    source: "runtime",
    severity: "error",
    category: "runtime",
    ...input,
  };
}

function normalizeViteFile(file: string): string {
  return file.trim().replace(/^file:\/\//, "");
}
