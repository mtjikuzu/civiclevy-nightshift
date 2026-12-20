import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createFreshWorktree,
  inspectWorktreeChanges,
  listRegisteredWorktrees,
  orderCrewBranches,
  parseCrewBranches,
  worktreeHasChanges
} from "../src/worktree.js";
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
    expect(requests).toContain(`-C /worktrees/r6d merge --no-edit origin/night/r7a`);
    expect(requests).toContain(`-C /worktrees/r6d merge --no-edit origin/night/r6c`);
    expect(requests.some((line) => line.includes("merge --no-edit origin/night/r6d"))).toBe(false);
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

  it("inspects the diff for real regular files and rejects gitlinks, nested repos and .worktrees", async () => {
    const valid = runnerFrom((request) => {
      const args = request.args ?? [];
      if (args.includes("--raw")) return ok(":100644 100644 0000000 0000001 M\tmain.go\n");
      if (args.includes("--others")) return ok("new.go\0");
      return fail("unexpected");
    });
    expect(
      await inspectWorktreeChanges({ runner: valid, worktreePath: "/wt", timeoutMs: 100 })
    ).toEqual({ ok: true, changedFiles: ["main.go", "new.go"], violations: [], reason: null });

    const gitlink = runnerFrom((request) => {
      if (request.args?.includes("--raw")) {
        return ok(":000000 160000 0000000 abc123 A\t.worktrees/r10b\n");
      }
      return ok("");
    });
    const gitlinkResult = await inspectWorktreeChanges({ runner: gitlink, worktreePath: "/wt", timeoutMs: 100 });
    expect(gitlinkResult.ok).toBe(false);
    expect(gitlinkResult.violations).toContain("gitlink .worktrees/r10b");

    const nested = runnerFrom((request) => {
      if (request.args?.includes("--raw")) return ok("");
      if (request.args?.includes("--others")) return ok("nested/\0");
      return fail("unexpected");
    });
    const nestedResult = await inspectWorktreeChanges({ runner: nested, worktreePath: "/wt", timeoutMs: 100 });
    expect(nestedResult.ok).toBe(false);
    expect(nestedResult.violations[0]).toContain("nested repository nested");

    const worktreesPath = runnerFrom((request) => {
      if (request.args?.includes("--raw")) return ok("");
      if (request.args?.includes("--others")) return ok(".worktrees/x/file.txt\0");
      return fail("unexpected");
    });
    const wtResult = await inspectWorktreeChanges({ runner: worktreesPath, worktreePath: "/wt", timeoutMs: 100 });
    expect(wtResult.ok).toBe(false);
    expect(wtResult.reason).toContain(".worktrees/");

    const clean = runnerFrom((request) => {
      if (request.args?.includes("--raw")) return ok("");
      return ok("");
    });
    expect(await inspectWorktreeChanges({ runner: clean, worktreePath: "/wt", timeoutMs: 100 })).toEqual({
      ok: false,
      changedFiles: [],
      violations: [],
      reason: "build produced no changes"
    });

    const diffFails = runnerFrom(() => fail("bad diff"));
    expect((await inspectWorktreeChanges({ runner: diffFails, worktreePath: "/wt", timeoutMs: 100 })).reason).toContain(
      "git diff failed: bad diff"
    );
    const lsFails = runnerFrom((request) => {
      if (request.args?.includes("--raw")) return ok("");
      return fail("bad ls");
    });
    expect((await inspectWorktreeChanges({ runner: lsFails, worktreePath: "/wt", timeoutMs: 100 })).reason).toContain(
      "git ls-files failed: bad ls"
    );
  });

  it("lists registered worktrees and tolerates git failure", async () => {
    const runner = runnerFrom(() => ok("worktree /repo\nHEAD abc\nworktree /wt/r6d\n"));
    expect(await listRegisteredWorktrees({ runner, repoPath: "/wt/r6d", timeoutMs: 100 })).toEqual([
      "/repo",
      "/wt/r6d"
    ]);
    const broken = runnerFrom(() => fail("no repo"));
    expect(await listRegisteredWorktrees({ runner: broken, repoPath: "/wt", timeoutMs: 100 })).toBeNull();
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
