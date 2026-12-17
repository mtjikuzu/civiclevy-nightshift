import { readFile as fsReadFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommandResult, CommandRunner } from "./command.js";
import { systemClock, type Clock } from "./clock.js";
import type { BacklogItem, CheckResult, VerifyResult } from "./types.js";

export const TEST_ENV: Record<string, string> = {
  CGO_ENABLED: "1",
  CIVICLEVY_REQUIRE_DB: "1",
  CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres?host=/var/run/postgresql"
};

export const MIGRATIONS_DIR = "internal/store/migrations";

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

/** Parses `go test -v -coverprofile=...` output for test counts and per-package coverage. */
export function parseTestOutput(output: string): ParsedTestOutput {
  let testCount = 0;
  for (const line of output.split(/\r?\n/)) {
    if (/^--- PASS: /.test(line)) testCount += 1;
  }
  const packages: { pkg: string; percentage: number }[] = [];
  const pattern = /^(?:ok|FAIL)\s+(\S+).*?coverage:\s+([\d.]+)% of statements/gm;
  let match = pattern.exec(output);
  while (match !== null) {
    packages.push({ pkg: match[1] ?? "", percentage: Number.parseFloat(match[2] ?? "0") });
    match = pattern.exec(output);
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
    dirs.add(slash === -1 ? "." : line.slice(0, slash));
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

/** Runs every verification check in the worktree, each yielding pass/fail plus an excerpt. */
export async function verifyWorktree(options: VerifyOptions): Promise<VerifyResult> {
  const { runner, worktreePath, commandTimeoutMs } = options;
  const clock = options.clock ?? systemClock;
  const readFile = options.readFile ?? ((path: string) => fsReadFile(path, "utf8"));
  const startedAt = clock.now().getTime();
  const checks: CheckResult[] = [];

  const gofmt = await runner.run({ command: "gofmt", args: ["-l", "."], cwd: worktreePath, timeoutMs: commandTimeoutMs });
  checks.push({
    name: "gofmt",
    passed: gofmt.exitCode === 0 && gofmt.stdout.trim() === "",
    excerpt:
      gofmt.exitCode === 0 && gofmt.stdout.trim() === ""
        ? ""
        : shortExcerpt(gofmt, `gofmt would reformat: ${gofmt.stdout.trim()}`)
  });

  const vet = await runner.run({ command: "go", args: ["vet", "./..."], cwd: worktreePath, timeoutMs: commandTimeoutMs });
  checks.push({
    name: "go vet",
    passed: vet.exitCode === 0,
    excerpt: vet.exitCode === 0 ? "" : shortExcerpt(vet, "go vet failed")
  });

  const lint = await runner.run({
    command: "golangci-lint",
    args: ["run"],
    cwd: worktreePath,
    timeoutMs: commandTimeoutMs
  });
  checks.push({
    name: "golangci-lint",
    passed: lint.exitCode === 0,
    excerpt: lint.exitCode === 0 ? "" : shortExcerpt(lint, "golangci-lint reported issues")
  });

  const testResult = await runner.run({
    command: "go",
    args: ["test", "-count=1", "-race", "-coverprofile=coverage.out", "-v", "./..."],
    cwd: worktreePath,
    env: TEST_ENV,
    timeoutMs: commandTimeoutMs
  });
  const testOutput = `${testResult.stdout}\n${testResult.stderr}`;
  const parsedTests = parseTestOutput(testOutput);
  checks.push({
    name: "go test",
    passed: testResult.exitCode === 0,
    excerpt: testResult.exitCode === 0 ? "" : shortExcerpt(testResult, "go test failed")
  });

  let modulePath: string | null = null;
  try {
    modulePath = modulePathFromGoMod(await readFile(join(worktreePath, "go.mod")));
  } catch {
    modulePath = null;
  }

  const baseTree = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "ls-tree", "-r", "--name-only", "origin/main"],
    timeoutMs: commandTimeoutMs
  });
  const baseDirs = baseTree.exitCode === 0 ? basePackageDirs(baseTree.stdout) : new Set<string>();
  const coverage = evaluateCoverage(parsedTests.packages, modulePath, baseDirs);
  const coverageExcerpt = coverage.passed
    ? ""
    : coverage.packages.length === 0
      ? "no per-package coverage reported"
      : coverage.failing
          .map((entry) => `${entry.relativeDir} ${entry.percentage}% < ${entry.threshold}%`)
          .join("\n")
          .slice(0, 600);
  checks.push({ name: "coverage", passed: coverage.passed, excerpt: coverageExcerpt });

  if (itemAllowsGoMod(options.item)) {
    checks.push({ name: "go.mod/go.sum", passed: true, excerpt: "" });
  } else {
    const goModDiff = await runner.run({
      command: "git",
      args: ["-C", worktreePath, "diff", "--name-only", "origin/main", "--", "go.mod", "go.sum"],
      timeoutMs: commandTimeoutMs
    });
    const changed = goModDiff.exitCode === 0 ? goModDiff.stdout.trim() : "";
    checks.push({
      name: "go.mod/go.sum",
      passed: goModDiff.exitCode === 0 && changed === "",
      excerpt:
        goModDiff.exitCode !== 0
          ? shortExcerpt(goModDiff, "git diff go.mod/go.sum failed")
          : changed === ""
            ? ""
            : `changed: ${changed.slice(0, 500)}`
    });
  }

  const baseMigrations = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "ls-tree", "-r", "--name-only", "origin/main", "--", MIGRATIONS_DIR],
    timeoutMs: commandTimeoutMs
  });
  const baseMigrationFiles =
    baseMigrations.exitCode === 0
      ? baseMigrations.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== "")
      : [];
  const changedMigrationsResult = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "diff", "--name-only", "origin/main", "--", MIGRATIONS_DIR],
    timeoutMs: commandTimeoutMs
  });
  const changedMigrations =
    changedMigrationsResult.exitCode === 0
      ? changedMigrationsResult.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== "")
      : [];
  const editedApplied = changedMigrations.filter((path) => baseMigrationFiles.includes(path));
  checks.push({
    name: "migrations",
    passed: baseMigrations.exitCode === 0 && changedMigrationsResult.exitCode === 0 && editedApplied.length === 0,
    excerpt:
      baseMigrations.exitCode !== 0
        ? shortExcerpt(baseMigrations, "git ls-tree migrations failed")
        : changedMigrationsResult.exitCode !== 0
          ? shortExcerpt(changedMigrationsResult, "git diff migrations failed")
          : editedApplied.length > 0
            ? `applied migrations edited: ${editedApplied.join(", ")}`
            : ""
  });

  const addedMarkers: string[] = [];
  const diff = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "diff", "origin/main", "--", "."],
    timeoutMs: commandTimeoutMs
  });
  if (diff.exitCode === 0) {
    for (const line of diff.stdout.split(/\r?\n/)) {
      if (!line.startsWith("+") || line.startsWith("+++")) continue;
      if (/\bnolint\b/.test(line) || /\bt\.Skip\b/.test(line)) {
        addedMarkers.push(line.trim().slice(0, 200));
      }
    }
  }
  const untracked = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "ls-files", "--others", "--exclude-standard"],
    timeoutMs: commandTimeoutMs
  });
  if (untracked.exitCode === 0) {
    for (const rawPath of untracked.stdout.split(/\r?\n/)) {
      const path = rawPath.trim();
      if (path === "") continue;
      try {
        const content = await readFile(join(worktreePath, path));
        for (const line of content.split(/\r?\n/)) {
          if (/\bnolint\b/.test(line) || /\bt\.Skip\b/.test(line)) {
            addedMarkers.push(`${path}: ${line.trim().slice(0, 160)}`);
          }
        }
      } catch {
        // A path listed by a fake runner may not exist on disk; ignore it.
      }
    }
  }
  checks.push({
    name: "nolint/t.Skip",
    passed: addedMarkers.length === 0,
    excerpt: addedMarkers.length > 0 ? `new nolint or t.Skip:\n${addedMarkers.slice(0, 5).join("\n")}`.slice(0, 600) : ""
  });

  return {
    passed: checks.every((check) => check.passed),
    checks,
    testCount: parsedTests.testCount,
    durationMs: Math.max(0, clock.now().getTime() - startedAt)
  };
}
