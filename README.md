# Ribbon

Ribbon is a calm terminal diagnostic tool for TypeScript and JavaScript web projects.

**Core sentence:** Ribbon turns error storms into cause ribbons.

## Why cause ribbons exist

Large projects can produce many downstream errors from one upstream break. Ribbon groups repeated diagnostics into probable root-cause clusters called **cause ribbons**, then ranks likely origin files so you can fix the first thing first.

## Install and development

Requirements: Node.js >= 20

```bash
npm install
npm run build
npm test
```

Run in development mode:

```bash
npm run dev -- check --demo
npm run dev -- doctor
```

## CLI examples

```bash
ribbon check
ribbon check --demo
ribbon check --json
ribbon check --audit
ribbon watch
ribbon doctor
```

## Pipe mode

Pipe mode reads diagnostic output from stdin. Structured tool modes (`--tool tsc`, `--tool eslint`, `--tool audit`, `--tool test`, `--tool runtime`) are more reliable than unknown mode because they know the exact output format.

```bash
# TypeScript — structured mode (recommended)
npm run build 2>&1 | ribbon pipe --tool tsc

# ESLint — structured mode (recommended)
npx eslint . --format json | ribbon pipe --tool eslint

# npm audit — structured mode (recommended)
npm audit --json | ribbon pipe --tool audit

# Vitest/Jest text failures — structured mode
npm test 2>&1 | ribbon pipe --tool test

# Node/Vite runtime or build failures — structured mode
node dist/index.js 2>&1 | ribbon pipe --tool runtime

# Unknown output — falls back to generic parsing
some-command 2>&1 | ribbon pipe
```

## Watch mode

`ribbon watch` runs the normal diagnostic pipeline once, then watches relevant project/config files and reports only cause-ribbon changes after edits.

```bash
ribbon watch
ribbon watch --ts
ribbon watch --eslint
```

The initial run prints the normal Ribbon summary. Later runs print only useful deltas such as:

```text
Resolved: Missing property: User.name (8 diagnostics removed)
Changed: Type mismatch: TS2322 (5 -> 2 diagnostics)
New: Test failure: calculateTotal (2 diagnostics)
```

Filesystem bursts are debounced and generated/dependency/cache directories are ignored. `--once` runs only the initial analysis and exists mainly for automation and smoke testing.

## What v1 supports

- Project fact detection (package manager, tsconfig, ESLint config, git changed files)
- Running TypeScript and ESLint checks when available
- Optional npm audit parsing (npm lockfile path only in v1)
- Parsing and normalizing diagnostics into one model
- Vitest/Jest-style failure parsing with project-local stack-frame origins
- Node/Vite runtime and build failure parsing with dependency/internal-frame filtering
- Deterministic clustering into cause ribbons
- Origin candidate ranking (top files to inspect first)
- Conservative upstream/downstream relationships between cause ribbons
- Calm terminal output and JSON output mode
- Pipe mode for parsing stdin diagnostics
- Watch mode with debounced cause-ribbon delta reporting

## What v1 does not support

- Desktop app UI
- Monaco/Tauri integration
- AI-assisted fixes or remote AI calls
- Automatic code modifications
- Full ecosystem audit support for pnpm/yarn/bun

## Example output

```text
Ribbon found 3 cause ribbons tying 42 problems

1. Missing property: User.name
   may explain: 18 TypeScript diagnostics
   origin candidate: src/types/user.ts
   confidence: 90%
   evidence: TS2339; 18 diagnostics; 7 files affected; repeated symbol 'name'
   try first: Check whether the symbol was renamed, moved, or not imported.
```

## Architecture overview

1. Collect tool output
2. Parse tool output
3. Normalize diagnostics
4. Build project index once (scan files, read contents)
5. Cluster into cause ribbons
6. Rank origin files using shared index
7. Infer conservative upstream/downstream ribbon relationships
8. Order likely root ribbons before downstream fallout
9. Print calm output

The core modules are separated from CLI commands so a future desktop app can import the same logic.

Building the project index once per run avoids repeated filesystem scans: every origin-ranking call reads from the in-memory index rather than rediscovering and rereading files on disk.


## Core evaluation corpus

Ribbon has a small deterministic root-cause evaluation corpus under `tests/eval/`.
It measures the product behavior rather than only individual heuristics:

- top-1 expected root-file accuracy
- top-3 expected root-file accuracy
- diagnostics-to-ribbons compression ratio
- false-grouped ribbons
- split expected causes
- expected causal relationship accuracy
- unexpected causal edges
- deterministic output across repeated runs

The corpus now includes general `tsconfig.paths` wildcards, inherited compiler options, re-export chains, runtime-extension imports, declaration files, duplicate definitions, and import-looking text that must not become graph edges.

Current measured baseline:

- 12 fixture projects
- 15 labeled root causes
- 19 diagnostics → 15 cause ribbons
- top-1 root-file accuracy: 15/15 (100%)
- top-3 root-file accuracy: 15/15 (100%)
- labeled upstream relationships: 0 (accuracy not applicable; no positive labels)
- unexpected causal relationships: 2 (both semantic errors survive repairing the missing brace with TypeScript 5.9.3)
- false-grouped ribbons: 0
- split causes: 0
- deterministic: yes

Future core changes should preserve or improve this baseline. A failing benchmark should normally be investigated rather than papered over by changing the expected root.

## Future plan

- Desktop app
- Monaco underlines
- xterm terminal
- GitHub Actions / CI mode
- Safe fix previews

## CI notes

When a new GitHub Actions workflow is introduced from a pull request for the first time, GitHub may require a maintainer to approve the workflow run before it executes.

## Design notes

**Why fingerprint on symbol identity, not message text** — The string "Property 'name' does not exist on type 'User'" appears in eighteen different files with eighteen different line numbers. The pair `User.name` appears once as a definition. Grouping by type-symbol pair rather than by message or location is what collapses an error storm into a single ribbon pointing at the source.

**Why determinism matters** — Same input produces byte-identical output: buckets are sorted by (file, line), ties are broken with explicit comparators, nothing depends on timestamps or randomness. Practical benefits: snapshot tests require no special mocking, CI diffs don't shift between runs, and a triage tool that reorders itself every run teaches you to ignore it.

**Why definition outranks error location in scoring** — The origin scorer gives +40 to the file that defines a missing type or symbol, and +20 to each file where a diagnostic appears. Those weights encode the real goal: the eighteen error sites are symptoms, and the one file containing `interface User` is where a single edit fixes all of them. Each ranked file carries its reasons — the output is meant to be an argument you can disagree with, not a black-box recommendation.

**Known limits** — Ribbon now builds project-local import reachability from the TypeScript AST and TypeScript's module resolver, including normal `tsconfig` inheritance/path semantics. Dynamic/computed imports and dependencies that resolve outside the indexed project remain non-edges by design. Definition discovery and confidence values are still heuristic: symbol/type definitions are found by lightweight content scans, and confidence values (0.9, 0.85, 0.45) are hand-set priors rather than calibrated probabilities.
