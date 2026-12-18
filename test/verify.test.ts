import { describe, expect, it } from "vitest";
import type { CommandRequest, CommandResult } from "../src/command.js";
import {
  MIGRATIONS_DIR,
  evaluateCoverage,
  itemAllowsGoMod,
  modulePathFromGoMod,
  parseTestOutput,
  verifyWorktree
} from "../src/verify.js";
import type { BacklogItem } from "../src/types.js";
import { FakeClock, fail, ok, runnerFrom } from "./helpers.js";

const item: BacklogItem = {
  id: "R6d",
  title: "Amend the same profile",
  source: "build-pack",
  estimateMinutes: 35,
  dependencies: ["R6c"],
  description: "Use the workflow.",
  cases: ["Given x, when y, then z."],
  order: 0
};

const TEST_OUTPUT = [
  "=== RUN   TestA",
  "--- PASS: TestA (0.00s)",
  "--- PASS: TestB (0.01s)",
  "ok  example.com/app/internal/old\t0.2s\tcoverage: 91.0% of statements",
  "ok  example.com/app/internal/new\t0.2s\tcoverage: 95.0% of statements"
].join("\n");

interface VerifyOverrides {
  gofmt?: CommandResult;
  vet?: CommandResult;
  lint?: CommandResult;
  test?: CommandResult;
  baseTree?: CommandResult;
  goModDiff?: CommandResult;
  migrationsBase?: CommandResult;
  migrationsDiff?: CommandResult;
  fullDiff?: CommandResult;
  untracked?: CommandResult;
  readFile?: (path: string) => Promise<string>;
}

function verifyRunner(overrides: VerifyOverrides = {}) {
  return runnerFrom((request: CommandRequest): CommandResult => {
    const args = request.args ?? [];
    if (request.command === "gofmt") return overrides.gofmt ?? ok("");
    if (request.command === "golangci-lint") return overrides.lint ?? ok("0 issues.\n");
    if (request.command === "go") {
      if (args[0] === "vet") return overrides.vet ?? ok("");
      if (args[0] === "test") return overrides.test ?? ok(TEST_OUTPUT);
    }
    if (request.command === "git") {
      if (args.includes("ls-tree")) {
        return args.includes(MIGRATIONS_DIR)
          ? overrides.migrationsBase ?? ok(`${MIGRATIONS_DIR}/00001_init.sql\n`)
          : overrides.baseTree ?? ok("internal/old/main.go\ninternal/old/main_test.go\n");
      }
      if (args.includes("diff")) {
        if (args.includes("go.mod")) return overrides.goModDiff ?? ok("");
        if (args.includes(MIGRATIONS_DIR)) return overrides.migrationsDiff ?? ok("");
        return overrides.fullDiff ?? ok("");
      }
      if (args.includes("ls-files")) return overrides.untracked ?? ok("");
    }
    return fail(`unexpected ${request.command} ${args.join(" ")}`);
  });
}

async function runVerify(overrides: VerifyOverrides = {}, overridesItem: BacklogItem = item) {
  const clock = new FakeClock(new Date("2025-05-01T22:00:00.000Z"));
  return verifyWorktree({
    runner: verifyRunner(overrides),
    worktreePath: "/wt",
    commandTimeoutMs: 5000,
    item: overridesItem,
    clock,
    readFile:
      overrides.readFile ??
      (async (path) => {
        if (path.endsWith("go.mod")) return "module example.com/app\n\ngo 1.22\n";
        throw new Error(`no file ${path}`);
      })
  });
}

describe("verify helpers", () => {
  it("parses test counts and per-package coverage", () => {
    expect(parseTestOutput(`${TEST_OUTPUT}\nFAIL\texample.com/app/bad\t0.1s\tcoverage: 40.0% of statements`)).toEqual({
      testCount: 2,
      packages: [
        { pkg: "example.com/app/internal/old", percentage: 91 },
        { pkg: "example.com/app/internal/new", percentage: 95 },
        { pkg: "example.com/app/bad", percentage: 40 }
      ]
    });
  });

  it("extracts the module path and decides go.mod allowance", () => {
    expect(modulePathFromGoMod("module github.com/x/y\n\ngo 1.22\n")).toBe("github.com/x/y");
    expect(modulePathFromGoMod("go 1.22\n")).toBeNull();
    expect(itemAllowsGoMod(item)).toBe(false);
    expect(itemAllowsGoMod({ ...item, description: "go.mod may change" })).toBe(true);
    expect(itemAllowsGoMod({ ...item, id: "E0", description: "Add CEL guards." })).toBe(true);
  });

  it("applies 85% for existing packages and 90% for new packages", () => {
    const baseDirs = new Set(["internal/old"]);
    const pass = evaluateCoverage(
      [
        { pkg: "example.com/app/internal/old", percentage: 85 },
        { pkg: "example.com/app/internal/new", percentage: 90 }
      ],
      "example.com/app",
      baseDirs
    );
    expect(pass.passed).toBe(true);
    expect(pass.packages.map((entry) => [entry.relativeDir, entry.isNew, entry.threshold])).toEqual([
      ["internal/old", false, 85],
      ["internal/new", true, 90]
    ]);

    const failExisting = evaluateCoverage(
      [{ pkg: "example.com/app/internal/old", percentage: 84.9 }],
      "example.com/app",
      baseDirs
    );
    expect(failExisting.passed).toBe(false);
    const failNew = evaluateCoverage(
      [{ pkg: "example.com/app/internal/new", percentage: 89.9 }],
      "example.com/app",
      baseDirs
    );
    expect(failNew.passed).toBe(false);
    expect(evaluateCoverage([], "example.com/app", baseDirs).passed).toBe(false);
    const rootPkg = evaluateCoverage([{ pkg: "example.com/app", percentage: 86 }], "example.com/app", new Set(["."]));
    expect(rootPkg.packages[0]?.relativeDir).toBe(".");
    const unknownModule = evaluateCoverage([{ pkg: "other/pkg", percentage: 86 }], null, baseDirs);
    expect(unknownModule.packages[0]?.relativeDir).toBe("other/pkg");
  });
});

describe("verify worktree", () => {
  it("passes when every check is green", async () => {
    const result = await runVerify();
    expect(result.passed).toBe(true);
    expect(result.testCount).toBe(2);
    expect(result.checks.map((check) => check.name)).toEqual([
      "gofmt",
      "go vet",
      "golangci-lint",
      "go test",
      "coverage",
      "go.mod/go.sum",
      "migrations",
      "nolint/t.Skip"
    ]);
    expect(result.checks.every((check) => check.passed)).toBe(true);
  });

  it("reports gofmt, vet, lint and go test failures with excerpts", async () => {
    const result = await runVerify({
      gofmt: ok("main.go\nother.go\n"),
      vet: fail("vet complains"),
      lint: fail("2 issues"),
      test: fail("--- FAIL: TestA\nassertion failed")
    });
    expect(result.passed).toBe(false);
    const byName = Object.fromEntries(result.checks.map((check) => [check.name, check]));
    expect(byName["gofmt"]?.passed).toBe(false);
    expect(byName["gofmt"]?.excerpt).toContain("main.go");
    expect(byName["go vet"]?.excerpt).toContain("vet complains");
    expect(byName["golangci-lint"]?.excerpt).toContain("2 issues");
    expect(byName["go test"]?.excerpt).toContain("assertion failed");
    expect(byName["coverage"]?.passed).toBe(false);
    expect(byName["coverage"]?.excerpt).toBe("no per-package coverage reported");
  });

  it("reports coverage below threshold with package details", async () => {
    const result = await runVerify({
      test: ok(
        [
          "--- PASS: TestA (0.00s)",
          "ok  example.com/app/internal/old\t0.2s\tcoverage: 80.0% of statements",
          "ok  example.com/app/internal/new\t0.2s\tcoverage: 85.0% of statements"
        ].join("\n")
      )
    });
    const coverage = result.checks.find((check) => check.name === "coverage");
    expect(coverage?.passed).toBe(false);
    expect(coverage?.excerpt).toContain("internal/old 80% < 85%");
    expect(coverage?.excerpt).toContain("internal/new 85% < 90%");
  });

  it("handles missing go.mod and git base tree failure conservatively", async () => {
    const result = await runVerify({
      baseTree: fail("git dead"),
      readFile: async () => {
        throw new Error("no go.mod");
      }
    });
    expect(result.checks.every((check) => check.passed)).toBe(true);
  });

  it("marks go.mod/go.sum changes as failures unless the item allows them", async () => {
    const failed = await runVerify({ goModDiff: ok("go.mod\ngo.sum\n") });
    const goModCheck = failed.checks.find((check) => check.name === "go.mod/go.sum");
    expect(goModCheck?.passed).toBe(false);
    expect(goModCheck?.excerpt).toContain("changed: go.mod");

    const allowedItem = { ...item, description: "This item adds the only new dependency." };
    const allowed = await runVerify({ goModDiff: ok("go.mod\n") }, allowedItem);
    expect(allowed.checks.find((check) => check.name === "go.mod/go.sum")).toEqual({
      name: "go.mod/go.sum",
      passed: true,
      excerpt: ""
    });

    const diffFailed = await runVerify({ goModDiff: fail("git diff dead") });
    expect(diffFailed.checks.find((check) => check.name === "go.mod/go.sum")?.excerpt).toContain(
      "git diff dead"
    );
  });

  it("fails side module and workspace files even when the item allows go.mod changes", async () => {
    const allowedItem = { ...item, description: "This item adds the only new dependency." };
    const tracked = await runVerify({ goModDiff: ok("go.mod\n_deps/go.mod\ngo.work\n") }, allowedItem);
    const trackedCheck = tracked.checks.find((check) => check.name === "go.mod/go.sum");
    expect(trackedCheck?.passed).toBe(false);
    expect(trackedCheck?.excerpt).toContain("_deps/go.mod, go.work");

    const untracked = await runVerify({ untracked: ok("_deps/go.mod\n_deps/go.sum\ninternal/new/x.go\n") }, allowedItem);
    const untrackedCheck = untracked.checks.find((check) => check.name === "go.mod/go.sum");
    expect(untrackedCheck?.passed).toBe(false);
    expect(untrackedCheck?.excerpt).toContain("_deps/go.mod, _deps/go.sum");
    expect(untrackedCheck?.excerpt).not.toContain("x.go");

    const untrackedSource = await runVerify({ untracked: ok("internal/new/x.go\n") });
    expect(untrackedSource.checks.find((check) => check.name === "go.mod/go.sum")?.passed).toBe(true);
  });

  it("detects edits to applied migrations and allows new migration files", async () => {
    const edited = await runVerify({
      migrationsDiff: ok(`${MIGRATIONS_DIR}/00001_init.sql\n${MIGRATIONS_DIR}/00002_new.sql\n`)
    });
    const migrationCheck = edited.checks.find((check) => check.name === "migrations");
    expect(migrationCheck?.passed).toBe(false);
    expect(migrationCheck?.excerpt).toContain("00001_init.sql");

    const onlyNew = await runVerify({ migrationsDiff: ok(`${MIGRATIONS_DIR}/00002_new.sql\n`) });
    expect(onlyNew.checks.find((check) => check.name === "migrations")?.passed).toBe(true);

    const listFailed = await runVerify({ migrationsBase: fail("ls-tree failed") });
    expect(listFailed.checks.find((check) => check.name === "migrations")?.excerpt).toContain("ls-tree failed");

    const diffFailed = await runVerify({ migrationsDiff: fail("diff failed") });
    expect(diffFailed.checks.find((check) => check.name === "migrations")?.excerpt).toContain("diff failed");
  });

  it("flags new nolint or t.Skip in tracked diffs and untracked files", async () => {
    const diff = [
      "diff --git a/main.go b/main.go",
      "+++ b/main.go",
      "+func f() { //nolint:gosec",
      "+  t.Skip(\"because\")",
      "-// old nolint without plus",
      "+ // harmless line"
    ].join("\n");
    const result = await runVerify({
      fullDiff: ok(diff),
      untracked: ok("new_file_test.go\n"),
      readFile: async (path) => {
        if (path.endsWith("go.mod")) return "module example.com/app\n";
        return "//nolint:errcheck\nfunc g() { t.Skip() }\n";
      }
    });
    const markers = result.checks.find((check) => check.name === "nolint/t.Skip");
    expect(markers?.passed).toBe(false);
    expect(markers?.excerpt).toContain("new nolint or t.Skip");
    expect(markers?.excerpt).toContain("new_file_test.go");
  });

  it("treats a failed full diff or unreadable untracked path as no new markers", async () => {
    const result = await runVerify({
      fullDiff: fail("diff dead"),
      untracked: ok("missing.go\n"),
      readFile: async (path) => {
        if (path.endsWith("go.mod")) throw new Error("missing");
        throw new Error("missing untracked");
      }
    });
    expect(result.checks.find((check) => check.name === "nolint/t.Skip")?.passed).toBe(true);
  });

  it("passes the required database environment and race/coverage flags to go test", async () => {
    const runner = verifyRunner();
    await verifyWorktree({
      runner,
      worktreePath: "/wt",
      commandTimeoutMs: 5000,
      item,
      readFile: async (path) => (path.endsWith("go.mod") ? "module example.com/app\n" : "")
    });
    const testRequest = runner.requests.find(
      (request) => request.command === "go" && (request.args ?? []).includes("test")
    );
    expect(testRequest?.args).toEqual(["test", "-count=1", "-race", "-coverprofile=coverage.out", "-v", "./..."]);
    expect(testRequest?.env).toEqual({
      CGO_ENABLED: "1",
      CIVICLEVY_REQUIRE_DB: "1",
      CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres?host=/var/run/postgresql"
    });
  });
});
