import { readFile as fsReadFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRequest, CommandResult, CommandRunner } from "./command.js";
import { systemClock, type Clock } from "./clock.js";
import type { BacklogItem, CheckResult, VerifyResult } from "./types.js";

export const TEST_ENV: Record<string, string> = {
  CGO_ENABLED: "1",
  CIVICLEVY_REQUIRE_DB: "1",
  CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres?host=/var/run/postgresql"
};

export const MIGRATIONS_DIR = "internal/store/migrations";

const MARKER_PATTERN = /\bnolint\b|\bt\.Skip\b/;

function shortExcerpt(result: CommandResult, fallback: string): string {
  const text = [result.stderr, result.stdout].filter((entry) => entry.trim() !== "").join("\n").trim();
  return (text || fallback).slice(0, 600);
}

/** An item allows go.mod/go.sum changes only when its own text says so. */
export function itemAllowsGoMod(item: BacklogItem): boolean {
  const text = `${item.description}\n${item.cases.join("\n")}`;
  // Roadmap decisions allow one new dependency (CEL), added once in E0.
  return item.id === "E0" || /\bgo\.mod\b|only new dependency|sole new dependency/i.test(text);
}

export interface PackageCoverage {
  pkg: string;
  percentage: number;
  relativeDir: string;
  isNew: boolean;
  threshold: number;
}

export interface ParsedTestOutput {
  testCount: number;
  packages: { pkg: string; percentage: number }[];
}

function stripTestStatusPrefix(line: string): string | null {
  if (line.startsWith("ok ") || line.startsWith("ok\t")) return line.slice(2);
  if (line.startsWith("FAIL ") || line.startsWith("FAIL\t")) return line.slice(4);
  return null;
}

function parsePackageCoverageLine(line: string): { pkg: string; percentage: number } | null {
  const afterStatus = stripTestStatusPrefix(line);
  if (afterStatus === null) return null;
  const coverageIndex = afterStatus.indexOf("coverage:");
  if (coverageIndex === -1) return null;
  const trimmed = afterStatus.trimStart();
  const pkgEnd = trimmed.search(/\s/);
  const pkg = pkgEnd === -1 ? trimmed : trimmed.slice(0, pkgEnd);
  if (pkg === "") return null;
  const suffix = afterStatus.slice(coverageIndex + "coverage:".length).trimStart();
  const percentEnd = suffix.indexOf("% of statements");
  if (percentEnd === -1) return null;
  const percentage = Number.parseFloat(suffix.slice(0, percentEnd).trim());
  if (Number.isNaN(percentage)) return null;
  return { pkg, percentage };
}

/** Parses `go test -v -coverprofile=...` output for test counts and per-package coverage. */
export function parseTestOutput(output: string): ParsedTestOutput {
  let testCount = 0;
  const packages: { pkg: string; percentage: number }[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("--- PASS: ")) testCount += 1;
    const parsed = parsePackageCoverageLine(line);
    if (parsed !== null) packages.push(parsed);
  }
  return { testCount, packages };
}

export function modulePathFromGoMod(goModText: string): string | null {
  const match = /^module\s+(\S+)/m.exec(goModText);
  return match?.[1] ?? null;
}

function relativePackageDir(pkg: string, modulePath: string | null): string {
  if (!modulePath) return pkg;
  if (pkg === modulePath) return ".";
  if (pkg.startsWith(`${modulePath}/`)) return pkg.slice(modulePath.length + 1);
  return pkg;
}

function basePackageDirs(lsTreeOutput: string): Set<string> {
  const dirs = new Set<string>();
  for (const rawLine of lsTreeOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.endsWith(".go") || line.endsWith("_test.go")) continue;
    const slash = line.lastIndexOf("/");
    if (slash === -1) dirs.add(".");
    else dirs.add(line.slice(0, slash));
  }
  return dirs;
}

export interface CoverageEvaluation {
  passed: boolean;
  packages: PackageCoverage[];
  failing: PackageCoverage[];
}

export function evaluateCoverage(
  parsedPackages: readonly { pkg: string; percentage: number }[],
  modulePath: string | null,
  baseDirs: ReadonlySet<string>
): CoverageEvaluation {
  const packages: PackageCoverage[] = parsedPackages.map((entry) => {
    const relativeDir = relativePackageDir(entry.pkg, modulePath);
    const isNew = !baseDirs.has(relativeDir);
    const threshold = isNew ? 90 : 85;
    return { pkg: entry.pkg, percentage: entry.percentage, relativeDir, isNew, threshold };
  });
  const failing = packages.filter((entry) => entry.percentage < entry.threshold);
  return { passed: packages.length > 0 && failing.length === 0, packages, failing };
}

export interface VerifyOptions {
  runner: CommandRunner;
  worktreePath: string;
  commandTimeoutMs: number;
  item: BacklogItem;
  clock?: Clock;
  readFile?: (path: string) => Promise<string>;
}

function commandCheck(name: string, result: CommandResult, failureFallback: string): CheckResult {
  if (result.exitCode === 0) return { name, passed: true, excerpt: "" };
  return { name, passed: false, excerpt: shortExcerpt(result, failureFallback) };
}

async function checkGofmt(runner: CommandRunner, worktreePath: string, timeoutMs: number): Promise<CheckResult> {
  const result = await runner.run({ command: "gofmt", args: ["-l", "."], cwd: worktreePath, timeoutMs });
  const clean = result.exitCode === 0 && result.stdout.trim() === "";
  if (clean) return { name: "gofmt", passed: true, excerpt: "" };
  return {
    name: "gofmt",
    passed: false,
    excerpt: shortExcerpt(result, `gofmt would reformat: ${result.stdout.trim()}`)
  };
}

async function runChecker(
  runner: CommandRunner,
  request: CommandRequest,
  name: string,
  fallback: string
): Promise<CheckResult> {
  const result = await runner.run(request);
  return commandCheck(name, result, fallback);
}

interface GoTestRun {
  check: CheckResult;
  parsed: ParsedTestOutput;
}

async function checkGoTest(runner: CommandRunner, worktreePath: string, timeoutMs: number): Promise<GoTestRun> {
  const result = await runner.run({
    command: "go",
    args: ["test", "-count=1", "-race", "-coverprofile=coverage.out", "-v", "./..."],
    cwd: worktreePath,
    env: TEST_ENV,
    timeoutMs
  });
  const output = `${result.stdout}\n${result.stderr}`;
  return {
    check: commandCheck("go test", result, "go test failed"),
    parsed: parseTestOutput(output)
  };
}

async function resolveModulePath(
  worktreePath: string,
  readFile: (path: string) => Promise<string>
): Promise<string | null> {
  try {
    return modulePathFromGoMod(await readFile(join(worktreePath, "go.mod")));
  } catch {
    return null;
  }
}

async function deriveBaseDirs(runner: CommandRunner, worktreePath: string, timeoutMs: number): Promise<Set<string>> {
  const baseTree = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "ls-tree", "-r", "--name-only", "origin/main"],
    timeoutMs
  });
  if (baseTree.exitCode !== 0) return new Set<string>();
  return basePackageDirs(baseTree.stdout);
}

function coverageExcerpt(coverage: CoverageEvaluation): string {
  if (coverage.passed) return "";
  if (coverage.packages.length === 0) return "no per-package coverage reported";
  return coverage.failing
    .map((entry) => `${entry.relativeDir} ${entry.percentage}% < ${entry.threshold}%`)
    .join("\n")
    .slice(0, 600);
}

async function checkCoverage(
  runner: CommandRunner,
  worktreePath: string,
  timeoutMs: number,
  parsed: ParsedTestOutput,
  readFile: (path: string) => Promise<string>
): Promise<CheckResult> {
  const modulePath = await resolveModulePath(worktreePath, readFile);
  const baseDirs = await deriveBaseDirs(runner, worktreePath, timeoutMs);
  const coverage = evaluateCoverage(parsed.packages, modulePath, baseDirs);
  return { name: "coverage", passed: coverage.passed, excerpt: coverageExcerpt(coverage) };
}

const ROOT_MODULE_FILES = ["go.mod", "go.sum"];
const MODULE_FILE_PATTERN = /(^|\/)(go\.mod|go\.sum|go\.work|go\.work\.sum)$/;

/**
 * Root go.mod/go.sum may change only when the item allows it. Any other Go module or
 * workspace file (a nested go.mod, go.work, go.work.sum) is never allowed: it would add
 * a dependency while sidestepping the root go.mod rule.
 */
async function checkGoMod(
  runner: CommandRunner,
  worktreePath: string,
  timeoutMs: number,
  item: BacklogItem
): Promise<CheckResult> {
  const diff = await runner.run({
    command: "git",
    args: [
      "-C",
      worktreePath,
      "diff",
      "--name-only",
      "origin/main",
      "--",
      "go.mod",
      "go.sum",
      ":(glob)**/go.mod",
      ":(glob)**/go.sum",
      ":(glob)**/go.work",
      ":(glob)**/go.work.sum"
    ],
    timeoutMs
  });
  if (diff.exitCode !== 0) {
    return {
      name: "go.mod/go.sum",
      passed: false,
      excerpt: shortExcerpt(diff, "git diff go.mod/go.sum failed")
    };
  }
  const untracked = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "ls-files", "--others", "--exclude-standard"],
    timeoutMs
  });
  if (untracked.exitCode !== 0) {
    return {
      name: "go.mod/go.sum",
      passed: false,
      excerpt: shortExcerpt(untracked, "git ls-files failed")
    };
  }
  const changed = [
    ...new Set([
      ...parseGitFileList(diff.stdout),
      ...parseGitFileList(untracked.stdout).filter((path) => MODULE_FILE_PATTERN.test(path))
    ])
  ];
  const sideFiles = changed.filter((path) => !ROOT_MODULE_FILES.includes(path));
  if (sideFiles.length > 0) {
    return {
      name: "go.mod/go.sum",
      passed: false,
      excerpt: `side module or workspace files are not allowed; declare dependencies in the root go.mod: ${sideFiles.join(", ")}`.slice(0, 600)
    };
  }
  if (changed.length === 0 || itemAllowsGoMod(item)) return { name: "go.mod/go.sum", passed: true, excerpt: "" };
  return { name: "go.mod/go.sum", passed: false, excerpt: `changed: ${changed.join("\n").slice(0, 500)}` };
}

function parseGitFileList(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function checkMigrations(
  runner: CommandRunner,
  worktreePath: string,
  timeoutMs: number
): Promise<CheckResult> {
  const base = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "ls-tree", "-r", "--name-only", "origin/main", "--", MIGRATIONS_DIR],
    timeoutMs
  });
  if (base.exitCode !== 0) {
    return { name: "migrations", passed: false, excerpt: shortExcerpt(base, "git ls-tree migrations failed") };
  }
  const changedResult = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "diff", "--name-only", "origin/main", "--", MIGRATIONS_DIR],
    timeoutMs
  });
  if (changedResult.exitCode !== 0) {
    return {
      name: "migrations",
      passed: false,
      excerpt: shortExcerpt(changedResult, "git diff migrations failed")
    };
  }
  const baseFiles = parseGitFileList(base.stdout);
  const editedApplied = parseGitFileList(changedResult.stdout).filter((path) => baseFiles.includes(path));
  if (editedApplied.length > 0) {
    return {
      name: "migrations",
      passed: false,
      excerpt: `applied migrations edited: ${editedApplied.join(", ")}`
    };
  }
  return { name: "migrations", passed: true, excerpt: "" };
}

function isAddedMarkerLine(line: string): boolean {
  return line.startsWith("+") && !line.startsWith("+++") && MARKER_PATTERN.test(line);
}

function collectDiffMarkers(diffOutput: string): string[] {
  const markers: string[] = [];
  for (const line of diffOutput.split(/\r?\n/)) {
    if (isAddedMarkerLine(line)) markers.push(line.trim().slice(0, 200));
  }
  return markers;
}

function markersInFile(path: string, content: string): string[] {
  const markers: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (MARKER_PATTERN.test(line)) markers.push(`${path}: ${line.trim().slice(0, 160)}`);
  }
  return markers;
}

async function markersInUntrackedFile(
  worktreePath: string,
  path: string,
  readFile: (filePath: string) => Promise<string>
): Promise<string[]> {
  try {
    return markersInFile(path, await readFile(join(worktreePath, path)));
  } catch {
    // A path listed by a fake runner may not exist on disk; ignore it.
    return [];
  }
}

async function collectUntrackedMarkers(
  untrackedOutput: string,
  worktreePath: string,
  readFile: (filePath: string) => Promise<string>
): Promise<string[]> {
  const markers: string[] = [];
  for (const rawPath of untrackedOutput.split(/\r?\n/)) {
    const path = rawPath.trim();
    if (path === "") continue;
    markers.push(...(await markersInUntrackedFile(worktreePath, path, readFile)));
  }
  return markers;
}

async function checkNoNewMarkers(
  runner: CommandRunner,
  worktreePath: string,
  timeoutMs: number,
  readFile: (filePath: string) => Promise<string>
): Promise<CheckResult> {
  const markers: string[] = [];
  const diff = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "diff", "origin/main", "--", "."],
    timeoutMs
  });
  if (diff.exitCode === 0) markers.push(...collectDiffMarkers(diff.stdout));
  const untracked = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "ls-files", "--others", "--exclude-standard"],
    timeoutMs
  });
  if (untracked.exitCode === 0) {
    markers.push(...(await collectUntrackedMarkers(untracked.stdout, worktreePath, readFile)));
  }
  if (markers.length === 0) return { name: "nolint/t.Skip", passed: true, excerpt: "" };
  return {
    name: "nolint/t.Skip",
    passed: false,
    excerpt: `new nolint or t.Skip:\n${markers.slice(0, 5).join("\n")}`.slice(0, 600)
  };
}

/** Runs every verification check in the worktree, each yielding pass/fail plus an excerpt. */
export async function verifyWorktree(options: VerifyOptions): Promise<VerifyResult> {
  const { runner, worktreePath, commandTimeoutMs, item } = options;
  const clock = options.clock ?? systemClock;
  const readFile = options.readFile ?? ((path: string) => fsReadFile(path, "utf8"));
  const startedAt = clock.now().getTime();
  const gofmtCheck = await checkGofmt(runner, worktreePath, commandTimeoutMs);
  const vetCheck = await runChecker(
    runner,
    { command: "go", args: ["vet", "./..."], cwd: worktreePath, timeoutMs: commandTimeoutMs },
    "go vet",
    "go vet failed"
  );
  const lintCheck = await runChecker(
    runner,
    { command: "golangci-lint", args: ["run"], cwd: worktreePath, timeoutMs: commandTimeoutMs },
    "golangci-lint",
    "golangci-lint reported issues"
  );
  const tests = await checkGoTest(runner, worktreePath, commandTimeoutMs);
  const coverageCheck = await checkCoverage(
    runner,
    worktreePath,
    commandTimeoutMs,
    tests.parsed,
    readFile
  );
  const goModCheck = await checkGoMod(runner, worktreePath, commandTimeoutMs, item);
  const migrationsCheck = await checkMigrations(runner, worktreePath, commandTimeoutMs);
  const markersCheck = await checkNoNewMarkers(runner, worktreePath, commandTimeoutMs, readFile);
  const checks: CheckResult[] = [
    gofmtCheck,
    vetCheck,
    lintCheck,
    tests.check,
    coverageCheck,
    goModCheck,
    migrationsCheck,
    markersCheck
  ];
  return {
    passed: checks.every((check) => check.passed),
    checks,
    testCount: tests.parsed.testCount,
    durationMs: Math.max(0, clock.now().getTime() - startedAt)
  };
}
