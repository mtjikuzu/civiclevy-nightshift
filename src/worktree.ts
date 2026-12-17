import { join } from "node:path";
import type { CommandResult, CommandRunner } from "./command.js";

export interface WorktreeOptions {
  runner: CommandRunner;
  repoPath: string;
  worktreeRoot: string;
  itemId: string;
  branch: string;
  ledgerBranches: readonly string[];
  timeoutMs: number;
}

export interface WorktreeResult {
  path: string;
  branch: string;
  base: string;
  mergedBranches: string[];
}

function excerpt(result: CommandResult): string {
  return (result.stderr || result.stdout || `exit code ${result.exitCode}`).trim().slice(0, 500);
}

/** Parses `git branch -r --no-merged origin/main` into crew `night/...` branches. */
export function parseCrewBranches(output: string): string[] {
  const branches: string[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^origin\//, "");
    if (line.startsWith("night/") && !branches.includes(line)) branches.push(line);
  }
  return branches;
}

/** Orders the crew's unmerged branches by shipment ledger order, then alphabetically. */
export function orderCrewBranches(branches: readonly string[], ledgerBranches: readonly string[]): string[] {
  const position = new Map<string, number>();
  ledgerBranches.forEach((branch, index) => position.set(branch, index));
  return [...branches].sort((a, b) => {
    const pa = position.get(a);
    const pb = position.get(b);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return a.localeCompare(b);
  });
}

/**
 * Cuts a fresh worktree for an item from origin/main and merges the crew's own
 * unmerged branches in ledger order so items stack.
 */
export async function createFreshWorktree(options: WorktreeOptions): Promise<WorktreeResult> {
  const { runner, repoPath, worktreeRoot, itemId, branch, timeoutMs } = options;
  const base = "origin/main";
  const path = join(worktreeRoot, itemId.toLowerCase());

  const fetch = await runner.run({ command: "git", args: ["-C", repoPath, "fetch", "origin"], timeoutMs });
  if (fetch.exitCode !== 0) {
    throw new Error(`git fetch origin failed: ${excerpt(fetch)}`);
  }

  const unmerged = await runner.run({
    command: "git",
    args: ["-C", repoPath, "branch", "-r", "--no-merged", base],
    timeoutMs
  });
  const remoteBranches = parseCrewBranches(unmerged.exitCode === 0 ? unmerged.stdout : "");
  const branchesToMerge = orderCrewBranches(
    remoteBranches.filter((candidate) => candidate !== branch),
    options.ledgerBranches
  );

  // Make the worktree fresh even if a previous attempt for this item left one behind.
  await runner.run({ command: "git", args: ["-C", repoPath, "worktree", "remove", "--force", path], timeoutMs });
  await runner.run({ command: "git", args: ["-C", repoPath, "branch", "-D", branch], timeoutMs });

  const add = await runner.run({
    command: "git",
    args: ["-C", repoPath, "worktree", "add", "-B", branch, path, base],
    timeoutMs
  });
  if (add.exitCode !== 0) {
    throw new Error(`git worktree add failed: ${excerpt(add)}`);
  }

  const mergedBranches: string[] = [];
  for (const candidate of branchesToMerge) {
    const merge = await runner.run({
      command: "git",
      args: ["-C", path, "merge", "--no-edit", candidate],
      timeoutMs
    });
    if (merge.exitCode !== 0) {
      throw new Error(`git merge ${candidate} failed: ${excerpt(merge)}`);
    }
    mergedBranches.push(candidate);
  }

  return { path, branch, base, mergedBranches };
}

export interface WorktreeChangesOptions {
  runner: CommandRunner;
  worktreePath: string;
  timeoutMs: number;
  base?: string;
}

/** True when the worktree has uncommitted changes or commits ahead of the base branch. */
export async function worktreeHasChanges(options: WorktreeChangesOptions): Promise<boolean> {
  const { runner, worktreePath, timeoutMs } = options;
  const base = options.base ?? "origin/main";
  const status = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "status", "--porcelain"],
    timeoutMs
  });
  if (status.exitCode !== 0) return true;
  if (status.stdout.trim() !== "") return true;

  const revList = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "rev-list", "--count", `${base}..HEAD`],
    timeoutMs
  });
  if (revList.exitCode === 0) {
    const count = Number.parseInt(revList.stdout.trim(), 10);
    if (Number.isFinite(count)) return count > 0;
  }

  const diff = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "diff", "--name-only", base],
    timeoutMs
  });
  if (diff.exitCode !== 0) return true;
  return diff.stdout.trim() !== "";
}
