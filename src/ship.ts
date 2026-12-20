import type { CommandResult, CommandRunner } from "./command.js";
import type { Redactor } from "./redact.js";
import type { SonarService } from "./sonar.js";
import type { BacklogItem, BuildResult, VerifyResult } from "./types.js";
import { inspectWorktreeChanges } from "./worktree.js";

export interface ShipOptions {
  runner: CommandRunner;
  item: BacklogItem;
  worktreePath: string;
  branch: string;
  timeoutMs: number;
  verify: VerifyResult;
  buildResult: BuildResult;
  itemCostUsd: number;
  itemCostKnown: boolean;
  sessionId: string;
  planSource: "agent" | "template";
  redactor: Redactor;
}

export interface ShipResult {
  shipped: boolean;
  existing: boolean;
  prUrl: string | null;
  prNumber: number | null;
  sonarGate: string | null;
  commitCreated: boolean;
  reason?: string;
  deferred?: boolean;
}

function excerptOf(result: { stdout: string; stderr: string; exitCode: number }): string {
  return (result.stderr || result.stdout || `exit code ${result.exitCode}`).trim().slice(0, 500);
}

export function sanitizeCommitSummary(finalText: string, item: BacklogItem): string {
  const cleaned = finalText
    .split(/\r?\n/)
    .filter((line) => !/co-authored-by\s*:/i.test(line))
    .join("\n")
    .trim();
  if (cleaned === "") return `Implements ${item.id}: ${item.title}.`;
  return cleaned.slice(0, 1200);
}

export function buildPrBody(options: {
  item: BacklogItem;
  verify: VerifyResult;
  buildResult: BuildResult;
  itemCostUsd: number;
  itemCostKnown: boolean;
  sessionId: string;
  planSource: "agent" | "template";
}): string {
  const checkLines = options.verify.checks
    .map((check) => `- ${check.name}: ${check.passed ? "pass" : "fail"}`)
    .join("\n");
  const seconds = Math.round(options.buildResult.durationMs / 1000);
  const cost = options.itemCostKnown ? `$${options.itemCostUsd.toFixed(4)}` : "cost unavailable";
  return `Item: ${options.item.id} · ${options.item.title}

## Checks
${checkLines || "- none"}
- tests: ${options.verify.testCount}

## Tirion
- Cost: ${cost}
- Time: ${seconds}s
- Session: ${options.sessionId}
- Plan source: ${options.planSource}
`;
}

// Only a valid empty list confirms that creating a pull request is safe.
export function parseExistingPr(stdout: string): { number: number | null; url: string | null } | null | undefined {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    if (parsed.length === 0) return null;
    const first = parsed[0];
    const number = Number.isSafeInteger(first?.number) && first.number > 0 ? first.number : null;
    const url = typeof first?.url === "string" && first.url.trim() ? first.url : null;
    return number === null && url === null ? undefined : { number, url };
  } catch {
    return undefined;
  }
}

export function parsePrUrl(stdout: string): { url: string | null; number: number | null } {
  const match = /(https?:\/\/\S+\/pull\/(\d+))/.exec(stdout);
  if (!match) return { url: null, number: null };
  return { url: match[1] ?? null, number: Number.parseInt(match[2] ?? "", 10) };
}

function lookupFailure(result: CommandResult): string {
  if (result.timedOut) return "timed out";
  if (result.cancelled) return "cancelled";
  return result.exitCode === 0 ? "invalid response" : excerptOf(result);
}

/** A separate read so losing a Sonar response can never replay a push. */
export async function readShipmentGate(ship: ShipResult, sonar: SonarService): Promise<ShipResult> {
  if (ship.prNumber === null) return ship;
  return { ...ship, sonarGate: await sonar.qualityGate(ship.prNumber).catch(() => null) };
}

/** Check for an open pull before touching the branch. A partial push is never safe to repeat. */
export async function shipItem(options: ShipOptions): Promise<ShipResult> {
  const { runner, item, worktreePath, branch, timeoutMs } = options;

  const existingList = await runner.run({
    command: "gh",
    args: ["pr", "list", "--head", branch, "--state", "open", "--json", "number,url", "--limit", "1"],
    cwd: worktreePath,
    timeoutMs
  });
  const failed = existingList.exitCode !== 0 || existingList.timedOut || existingList.cancelled;
  const existing = failed ? undefined : parseExistingPr(existingList.stdout);
  if (existing === undefined) {
    return {
      shipped: false,
      existing: false,
      prUrl: null,
      prNumber: null,
      sonarGate: null,
      commitCreated: false,
      deferred: true,
      reason: options.redactor.redactString(`gh pr list failed: ${lookupFailure(existingList)}`)
    };
  }
  if (existing) {
    return {
      shipped: true,
      existing: true,
      prUrl: existing.url,
      prNumber: existing.number,
      sonarGate: null,
      commitCreated: false
    };
  }

  const inspection = await inspectWorktreeChanges({ runner, worktreePath, timeoutMs });
  if (!inspection.ok) {
    return {
      shipped: false,
      existing: false,
      prUrl: null,
      prNumber: null,
      sonarGate: null,
      commitCreated: false,
      reason: inspection.reason ?? "worktree has no shippable changes"
    };
  }

  const subject = `${item.id} ${item.title}`;
  const summary = options.redactor.redactString(sanitizeCommitSummary(options.buildResult.finalText, item));

  let commitCreated = false;
  const status = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "status", "--porcelain"],
    timeoutMs
  });
  if (status.exitCode !== 0) {
    return {
      shipped: false,
      existing: false,
      prUrl: null,
      prNumber: null,
      sonarGate: null,
      commitCreated,
      reason: `git status failed: ${excerptOf(status)}`
    };
  }
  if (status.stdout.trim() !== "") {
    const add = await runner.run({ command: "git", args: ["-C", worktreePath, "add", "-A"], timeoutMs });
    if (add.exitCode !== 0) {
      return {
        shipped: false,
        existing: false,
        prUrl: null,
        prNumber: null,
        sonarGate: null,
        commitCreated,
        reason: `git add failed: ${excerptOf(add)}`
      };
    }
    const commit = await runner.run({
      command: "git",
      args: ["-C", worktreePath, "commit", "-m", subject, "-m", summary],
      timeoutMs
    });
    if (commit.exitCode !== 0) {
      return {
        shipped: false,
        existing: false,
        prUrl: null,
        prNumber: null,
        sonarGate: null,
        commitCreated,
        reason: `git commit failed: ${excerptOf(commit)}`
      };
    }
    commitCreated = true;
  }

  const push = await runner.run({
    command: "git",
    args: ["-C", worktreePath, "push", "-u", "origin", branch],
    timeoutMs
  });
  if (push.exitCode !== 0) {
    return {
      shipped: false,
      existing: false,
      prUrl: null,
      prNumber: null,
      sonarGate: null,
      commitCreated,
      reason: `git push failed: ${excerptOf(push)}`
    };
  }

  const body = buildPrBody({
    item,
    verify: options.verify,
    buildResult: options.buildResult,
    itemCostUsd: options.itemCostUsd,
    itemCostKnown: options.itemCostKnown,
    sessionId: options.sessionId,
    planSource: options.planSource
  });
  const create = await runner.run({
    command: "gh",
    args: ["pr", "create", "--base", "main", "--head", branch, "--title", subject, "--body", body],
    cwd: worktreePath,
    timeoutMs
  });
  if (create.exitCode !== 0) {
    return {
      shipped: false,
      existing: false,
      prUrl: null,
      prNumber: null,
      sonarGate: null,
      commitCreated,
      reason: `gh pr create failed: ${excerptOf(create)}`
    };
  }

  const parsed = parsePrUrl(create.stdout);
  return {
    shipped: true,
    existing: false,
    prUrl: parsed.url,
    prNumber: parsed.number,
    sonarGate: null,
    commitCreated
  };
}
