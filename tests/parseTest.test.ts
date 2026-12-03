import { describe, expect, it } from "vitest";
import { parseTestOutput } from "../src/parsers/parseTest.js";

describe("parseTestOutput", () => {
  it("parses a Vitest failure and prefers implementation frame", () => {
    const output = [
      " FAIL  tests/user.test.ts > user service > creates user",
      "AssertionError: expected 1 to be 2",
      " ❯ createUser src/user.ts:12:5",
      " ❯ tests/user.test.ts:8:3",
    ].join("\n");

    const diagnostics = parseTestOutput(output);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      source: "test",
      category: "test",
      testName: "user service > creates user",
      message: "expected 1 to be 2",
      file: "src/user.ts",
      line: 12,
      column: 5,
      symbol: "createUser",
    });
    expect(diagnostics[0]?.relatedFiles).toContain("tests/user.test.ts");
    expect(diagnostics[0]?.stackFrames).toHaveLength(2);
  });

  it("parses Jest bullet failures with expected and received", () => {
    const output = [
      "FAIL tests/user.test.ts",
      "  ● user service › creates user",
      "    expect(received).toBe(expected)",
      "    Expected: 2",
      "    Received: 1",
      "      at createUser (src/user.ts:12:5)",
      "      at Object.<anonymous> (tests/user.test.ts:8:3)",
    ].join("\n");

    const diagnostics = parseTestOutput(output);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      testName: "user service > creates user",
      expected: "2",
      received: "1",
      file: "src/user.ts",
      line: 12,
      column: 5,
      symbol: "createUser",
    });
  });

  it("parses multiple failures independently", () => {
    const output = [
      "FAIL tests/a.test.ts",
      "  ● A › first",
      "    Error: first failed",
      "      at first (src/a.ts:2:1)",
      "FAIL tests/b.test.ts",
      "  ● B › second",
      "    Error: second failed",
      "      at second (src/b.ts:3:1)",
    ].join("\n");

    expect(parseTestOutput(output)).toHaveLength(2);
  });

  it("ignores dependency frames when choosing the diagnostic origin", () => {
    const output = [
      " FAIL  tests/a.test.ts > A > fails",
      "Error: boom",
      " ❯ helper node_modules/pkg/index.js:2:1",
      " ❯ app src/app.ts:9:4",
      " ❯ tests/a.test.ts:5:2",
    ].join("\n");

    expect(parseTestOutput(output)[0]).toMatchObject({
      file: "src/app.ts",
      symbol: "app",
    });
  });

  it("returns an empty result for malformed unrelated text", () => {
    expect(() => parseTestOutput("hello\nthis is not test output")).not.toThrow();
    expect(parseTestOutput("hello\nthis is not test output")).toEqual([]);
  });
});
