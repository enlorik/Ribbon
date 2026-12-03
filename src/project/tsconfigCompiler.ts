import path from "node:path";
import ts from "typescript";

export function readTsconfigCompilerOptions(
  tsconfigPath: string,
): ts.CompilerOptions | undefined {
  const config = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (config.error) {
    return undefined;
  }

  const host: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: () => [],
  };

  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    host,
    path.dirname(tsconfigPath),
    undefined,
    tsconfigPath,
  );

  return parsed.options;
}
