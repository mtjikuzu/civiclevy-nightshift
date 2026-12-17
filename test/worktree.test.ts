import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFreshWorktree, orderCrewBranches, parseCrewBranches, worktreeHasChanges } from "../src/worktree.js";
import { fail, ok, runnerFrom } from "./helpers.js";

describe("worktree management", () => {
  it("parses crew remote branches and ignores other branches", () => {
    expect(
      parseCrewBranches("  origin/night/r6d\n  origin/main\n  origin/night/r6c\n  night/r6d\n  origin/night/r6e\n")
    ).toEqual(["night/r6d", "night/r6c", "night/r6e"]);
  });

  it("orders crew branches by shipment ledger order and then alphabetically", () => {
    expect(
      orderCrewBranches(["night/c", "night/b", "night/a"], ["night/b", "night/a"])
    ).toEqual(["night/b", "night/a", "night/c"]);
    expect(orderCrewBranches(["night/z"], [])).toEqual(["night/z"]);
  });

  it("cuts a fresh worktree from origin/main and merges unmerged crew branches in order", async () => {
    const requests: string[] = [];
    const runner = runnerFrom((request) => {
      const args = request.args ?? [];
      requests.push(args.join(" "));
      if (args.includes("fetch")) return ok();
      if (args.includes("--no-merged")) {
        return ok("  origin/night/r6c\n  origin/night/r6d\n  origin/main\n  origin/night/r7a\n");
      }
      if (args.includes("remove") || args.includes("branch")) return fail("not found");
      if (args.includes("add")) return ok();
      if (args.includes("merge")) return ok();
      return ok();
    });
    const result = await createFreshWorktree({
      runner,
      repoPath: "/repo",
      worktreeRoot: "/worktrees",
      itemId: "R6d",
      branch: "night/r6d",
      ledgerBranches: ["night/r7a", "night/r6c"],
      timeoutMs: 5000
    });
    expect(result).toEqual({
      path: join("/worktrees", "r6d"),
      branch: "night/r6d",
      base: "origin/main",
      mergedBranches: ["night/r7a", "night/r6c"]
    });
    expect(requests).toContain("-C /repo fetch origin");
    expect(requests).toContain(`-C /worktrees/r6d merge --no-edit night/r7a`);
    expect(requests).toContain(`-C /worktrees/r6d merge --no-edit night/r6c`);
    expect(requests.some((line) => line.includes("merge --no-edit night/r6d"))).toBe(false);
  });

  it("detects worktree changes from status, commits ahead or a diff fallback", async () => {
    const statusChanged = runnerFrom(() => ok(" M main.go\n"));
    expect(
      await worktreeHasChanges({ runner: statusChanged, worktreePath: "/wt", timeoutMs: 100 })
    ).toBe(true);
    expect(statusChanged.requests).toHaveLength(1);

    const committed = runnerFrom((request) => {
      if (request.args?.includes("status")) return ok("");
      return ok("2\n");
    });
    expect(
      await worktreeHasChanges({ runner: committed, worktreePath: "/wt", timeoutMs: 100 })
    ).toBe(true);

    const clean = runnerFrom((request) => {
      if (request.args?.includes("status")) return ok("");
      return ok("0\n");
    });
    expect(
      await worktreeHasChanges({ runner: clean, worktreePath: "/wt", timeoutMs: 100 })
    ).toBe(false);

    const diffFallback = runnerFrom((request) => {
      if (request.args?.includes("status")) return ok("");
      if (request.args?.includes("rev-list")) return fail("no history");
      if (request.args?.includes("diff")) return ok("main.go\n");
      return fail("unexpected");
    });
    expect(
      await worktreeHasChanges({ runner: diffFallback, worktreePath: "/wt", timeoutMs: 100 })
    ).toBe(true);

    const brokenStatus = runnerFrom(() => fail("no repo"));
    expect(
      await worktreeHasChanges({ runner: brokenStatus, worktreePath: "/wt", timeoutMs: 100 })
    ).toBe(true);
  });

  it("throws when fetch, worktree add or merge fails", async () => {
    await expect(
      createFreshWorktree({
        runner: runnerFrom((request) => {
          if (request.args?.includes("fetch")) return fail("network down");
          return ok();
        }),
        repoPath: "/repo",
        worktreeRoot: "/wt",
        itemId: "R6d",
        branch: "night/r6d",
        ledgerBranches: [],
        timeoutMs: 100
      })
    ).rejects.toThrow("git fetch origin failed: network down");

    await expect(
      createFreshWorktree({
        runner: runnerFrom((request) => {
          const args = request.args ?? [];
          if (args.includes("fetch")) return ok();
          if (args.includes("--no-merged")) return ok("origin/night/old\n");
          if (args.includes("add")) return fail("add exploded");
          return ok();
        }),
        repoPath: "/repo",
        worktreeRoot: "/wt",
        itemId: "R6d",
        branch: "night/r6d",
        ledgerBranches: [],
        timeoutMs: 100
      })
    ).rejects.toThrow("git worktree add failed: add exploded");

    await expect(
      createFreshWorktree({
        runner: runnerFrom((request) => {
          const args = request.args ?? [];
          if (args.includes("fetch")) return ok();
          if (args.includes("--no-merged")) return ok("origin/night/old\n");
          if (args.includes("add")) return ok();
          if (args.includes("merge")) return fail("conflict");
          return ok();
        }),
        repoPath: "/repo",
        worktreeRoot: "/wt",
        itemId: "R6d",
        branch: "night/r6d",
        ledgerBranches: [],
        timeoutMs: 100
      })
    ).rejects.toThrow("git merge night/old failed: conflict");
  });
});
