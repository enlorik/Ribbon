import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import {
  collectCheckResult,
  parsePositiveIntOption,
  type CheckOptions,
  type CollectedCheckResult,
} from "./check.js";
import { compareCheckResults, formatRibbonDelta } from "../core/delta.js";
import { formatCheckOutput } from "../core/formatOutput.js";

export interface WatchOptions extends CheckOptions {
  debounceMs?: string;
  once?: boolean;
}

interface WatchHandle {
  close(): void;
  onError?(handler: (error: Error) => void): void;
}

export interface WatchDependencies {
  collect?: (options: CheckOptions) => Promise<CollectedCheckResult>;
  createWatcher?: (root: string, onChange: () => void) => WatchHandle;
  writeStdout?: (value: string) => void;
  writeStderr?: (value: string) => void;
}

const IGNORED_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  "out",
  ".turbo",
  ".cache",
]);

const RELEVANT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
  ".json",
]);

export async function runWatch(
  options: WatchOptions,
  dependencies: WatchDependencies = {},
): Promise<number> {
  const collect = dependencies.collect ?? collectCheckResult;
  const writeStdout =
    dependencies.writeStdout ?? ((value: string) => process.stdout.write(value));
  const writeStderr =
    dependencies.writeStderr ?? ((value: string) => process.stderr.write(value));
  const root = path.resolve(options.root ?? process.cwd());
  const checkOptions: CheckOptions = {
    root,
    ...(options.demo !== undefined ? { demo: options.demo } : {}),
    ...(options.ts !== undefined ? { ts: options.ts } : {}),
    ...(options.eslint !== undefined ? { eslint: options.eslint } : {}),
    ...(options.audit !== undefined ? { audit: options.audit } : {}),
    ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
    ...(options.noColor !== undefined ? { noColor: options.noColor } : {}),
    ...(options.verbose !== undefined ? { verbose: options.verbose } : {}),
  };

  let initial: CollectedCheckResult;
  try {
    initial = await collect(checkOptions);
  } catch (error) {
    writeStderr(
      "Ribbon watch could not complete initial check: " +
        errorMessage(error) +
        "\n",
    );
    return 2;
  }

  const canColor = !options.noColor && Boolean(process.stdout.isTTY);
  writeStdout("Ribbon watch\n\n");
  writeStdout(
    formatCheckOutput(initial.result, {
      color: canColor,
      verbose: Boolean(options.verbose),
    }) + "\n",
  );

  if (options.once || initial.exitCode === 2) {
    return initial.exitCode;
  }

  let previous = initial.result;
  let stopped = false;
  let running = false;
  let rerunRequested = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const debounceMs = parsePositiveIntOption(options.debounceMs, 150);

  const runAgain = async (): Promise<void> => {
    if (stopped) return;
    if (running) {
      rerunRequested = true;
      return;
    }

    running = true;
    try {
      const current = await collect(checkOptions);
      const delta = compareCheckResults(previous, current.result);
      const output = formatRibbonDelta(delta);
      if (output) {
        writeStdout("\n" + output + "\n");
      }
      previous = current.result;
    } catch (error) {
      writeStderr(
        "Ribbon watch check failed: " + errorMessage(error) + "\n",
      );
    } finally {
      running = false;
      if (rerunRequested && !stopped) {
        rerunRequested = false;
        schedule();
      }
    }
  };

  const schedule = (): void => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void runAgain();
    }, debounceMs);
  };

  let watcher: WatchHandle;
  try {
    watcher = (dependencies.createWatcher ?? createProjectWatcher)(root, schedule);
  } catch (error) {
    writeStderr(
      "Ribbon watch could not start filesystem watcher: " +
        errorMessage(error) +
        "\n",
    );
    return 2;
  }

  return new Promise<number>((resolve) => {
    const close = (exitCode = 0): void => {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      watcher.close();
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      resolve(exitCode);
    };

    const onSigint = (): void => close(0);
    const onSigterm = (): void => close(0);

    watcher.onError?.((error) => {
      writeStderr("Ribbon watch filesystem error: " + errorMessage(error) + "\n");
      close(2);
    });

    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigterm);
  });
}

export function createProjectWatcher(
  root: string,
  onChange: () => void,
): WatchHandle {
  const watcher: FSWatcher = watch(
    root,
    { recursive: true },
    (_eventType, filename) => {
      if (shouldReactToChange(filename?.toString())) {
        onChange();
      }
    },
  );

  return {
    close: () => watcher.close(),
    onError: (handler) => {
      watcher.on("error", handler);
    },
  };
}

export function shouldReactToChange(filename: string | undefined): boolean {
  if (!filename) return true;
  const normalized = filename.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.some((segment) => IGNORED_SEGMENTS.has(segment))) {
    return false;
  }

  const base = path.posix.basename(normalized);
  if (
    base === "package.json" ||
    base === "package-lock.json" ||
    base === "pnpm-lock.yaml" ||
    base === "yarn.lock" ||
    base === "bun.lock" ||
    base === "bun.lockb" ||
    base.startsWith("tsconfig") ||
    base.startsWith("eslint.config") ||
    base.startsWith(".eslintrc")
  ) {
    return true;
  }

  return RELEVANT_EXTENSIONS.has(path.posix.extname(base));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
