import { describe, expect, it } from "vitest";
import { parseRuntimeOutput } from "../src/parsers/parseRuntime.js";

describe("parseRuntimeOutput", () => {
  it("parses a Node TypeError and prefers the first project frame", () => {
    const output = [
      "TypeError: Cannot read properties of undefined (reading 'id')",
      "    at loadUser (src/user.ts:12:5)",
      "    at main (src/index.ts:4:2)",
      "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
    ].join("\n");

    expect(parseRuntimeOutput(output)[0]).toMatchObject({
      source: "runtime",
      category: "runtime",
      errorType: "TypeError",
      message: "Cannot read properties of undefined (reading 'id')",
      file: "src/user.ts",
      line: 12,
      column: 5,
      symbol: "loadUser",
    });
  });

  it("ignores dependency frames above the first project frame", () => {
    const output = [
      "Error: boom",
      "    at wrapper (node_modules/pkg/index.js:2:1)",
      "    at runApp (src/app.ts:9:4)",
      "    at node:internal/modules/run_main:123:5",
    ].join("\n");

    expect(parseRuntimeOutput(output)[0]).toMatchObject({
      file: "src/app.ts",
      symbol: "runApp",
    });
  });

  it("parses repeated Node failures as separate diagnostics", () => {
    const output = [
      "TypeError: first",
      "    at loadUser (src/user.ts:12:5)",
      "",
      "TypeError: second",
      "    at loadUser (src/user.ts:12:5)",
    ].join("\n");

    expect(parseRuntimeOutput(output)).toHaveLength(2);
  });

  it("parses a Vite internal server error with File location", () => {
    const output = [
      "[vite] Internal server error: Failed to resolve import \"./missing\" from \"src/App.tsx\". Does the file exist?",
      "  Plugin: vite:import-analysis",
      "  File: /project/src/App.tsx:2:18",
    ].join("\n");

    expect(parseRuntimeOutput(output)[0]).toMatchObject({
      errorType: "ViteError",
      file: "/project/src/App.tsx",
      line: 2,
      column: 18,
      message: 'Failed to resolve import "./missing" from "src/App.tsx". Does the file exist?',
    });
  });

  it("parses Vite/esbuild transform error lines", () => {
    const output = '/project/src/App.tsx:10:5: ERROR: Expected "}" but found "else"';

    expect(parseRuntimeOutput(output)[0]).toMatchObject({
      errorType: "BuildError",
      file: "/project/src/App.tsx",
      line: 10,
      column: 5,
      message: 'Expected "}" but found "else"',
    });
  });

  it("returns empty output for malformed unrelated text", () => {
    expect(() => parseRuntimeOutput("server started\nhello")).not.toThrow();
    expect(parseRuntimeOutput("server started\nhello")).toEqual([]);
  });
});
