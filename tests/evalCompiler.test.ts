import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { evalCorpus, type EvalCorpusCase } from "./eval/corpus.js";

function compile(fixture: EvalCorpusCase, repair = false) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ribbon-compiler-"));
  try {
    for (const [file, source] of Object.entries(fixture.files)) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, repair && file === "src/types/user.ts" ? source + "}\n" : source);
    }
    const config = path.join(root, "tsconfig.json");
    writeFileSync(config, fixture.tsconfig ?? "{}");
    const parsed = ts.getParsedCommandLineOfConfigFile(config, {
      noEmit: true, types: [], module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve,
      skipLibCheck: true,
    }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")); } });
    if (!parsed) throw new Error("Missing parsed configuration");
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    return [...parsed.errors, ...ts.getPreEmitDiagnostics(program)].map(d => ({
      file: d.file ? path.relative(root, d.file.fileName).split(path.sep).join("/") : "",
      code: "TS" + d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
    })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("compares committed TypeScript fixtures with the pinned compiler", () => {
  expect(ts.version).toBe("5.9.3");
  for (const fixture of evalCorpus.filter(f => f.diagnostics.every(d => d.source === "typescript"))) {
    const actual = compile(fixture);
    const expected = fixture.diagnostics.map(d => ({ file: d.file, code: d.code, message: d.message }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    console.log(JSON.stringify({ fixture: fixture.name, actual, expected }));
    expect.soft(actual, fixture.name).toEqual(expected);
  }
});

it("measures which diagnostics survive repairing only the missing brace", () => {
  const fixture = evalCorpus.find(f => f.name === "multi-family upstream syntax cascade")!;
  const before = compile(fixture);
  const after = compile(fixture, true);
  console.log(JSON.stringify({ fixture: fixture.name, before, after }));
  expect(before.some(d => d.code === "TS1005")).toBe(true);
  expect(after.some(d => d.code === "TS1005")).toBe(false);
  expect(after.map(d => d.code).sort()).toEqual(["TS2322", "TS2339"]);
});

it("probes a single upstream declaration repair across diagnostic families", () => {
  // Candidate counterfactual: a wrong exported type annotation makes the
  // initializer invalid and changes the type seen by both consumers.
  const fixture: EvalCorpusCase = {
    name: "exported declaration type cascade probe",
    files: {
      "src/model.ts": "export const model: number = { name: 'Ada' };\n",
      "src/consumer.ts": "import { model } from './model.js';\nexport const name = model.name;\nexport const value: { name: string } = model;\n",
    },
    diagnostics: [],
    expectedCauses: [],
  };
  const modelSource = fixture.files["src/model.ts"];
  if (modelSource === undefined) throw new Error("Missing cascade model source");
  const repaired = {
    ...fixture,
    files: {
      ...fixture.files,
      "src/model.ts": modelSource.replace(": number", ": { name: string }"),
    },
  };
  const before = compile(fixture);
  const after = compile(repaired);
  console.log(JSON.stringify({ fixture: fixture.name, before, after }));
  expect(before.map(d => d.code).sort()).toEqual(["TS2322", "TS2322", "TS2339"]);
  expect(before.filter(d => d.file === "src/model.ts")).toHaveLength(1);
  expect(before.filter(d => d.file === "src/consumer.ts")).toHaveLength(2);
  expect(after).toEqual([]);
});
