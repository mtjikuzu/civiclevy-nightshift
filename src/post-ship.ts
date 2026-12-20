import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { buildItem, writeTaskFile } from "./build.js";
import type { CrewDependencies } from "./crew.js";
import type { Clock, Sleeper } from "./clock.js";
import type { CommandRunner } from "./command.js";
import type { SonarGateCondition, SonarIssue, SonarService } from "./sonar.js";
import type { BacklogItem } from "./types.js";

export const PR_CHECK_POLL_INTERVAL_MS = 30_000;
export const PR_CHECK_TIMEOUT_MS = 15 * 60_000;
export const MAX_POST_SHIP_FIX_ROUNDS = 2;

export interface PrCheck {
  name: string;
  state: string;
  bucket: string;
  description: string;
  link: string;
}

export type PrCheckStatus = "green" | "red" | "pending";

export interface PrChecksEvaluation {
  status: PrCheckStatus;
  failed: PrCheck[];
  pending: PrCheck[];
}

export function parsePrChecks(stdout: string): PrCheck[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const checks: PrCheck[] = [];
  for (const raw of parsed) {
    if (raw === null || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const text = (key: string): string => (typeof entry[key] === "string" ? (entry[key] as string) : "");
    checks.push({
      name: text("name"),
      state: text("state"),
      bucket: text("bucket"),
      description: text("description"),
      link: text("link")
    });
  }
  return checks;
}

function textField(entry: Record<string, unknown>, key: string): string {
  const value = entry[key];
  return typeof value === "string" ? value : "";
}

function rollupEntryToCheck(entry: Record<string, unknown>): PrCheck {
  const bucket = textField(entry, "bucket");
  if (textField(entry, "__typename") === "StatusContext" || (textField(entry, "context") !== "" && textField(entry, "name") === "")) {
    return {
      name: textField(entry, "context") || textField(entry, "name"),
      state: textField(entry, "state"),
      bucket: bucket,
      description: textField(entry, "description"),
      link: textField(entry, "targetUrl") || textField(entry, "link")
    };
  }
  const conclusion = textField(entry, "conclusion");
  const status = textField(entry, "status");
  const state = conclusion !== "" && conclusion.toLowerCase() !== "null" ? conclusion : status;
  return {
    name: textField(entry, "name") || textField(entry, "context"),
    state,
    bucket,
    description: textField(entry, "title") || textField(entry, "description"),
    link: textField(entry, "detailsUrl") || textField(entry, "link") || textField(entry, "targetUrl")
  };
}

/** Parses `gh pr view --json statusCheckRollup` (CheckRun and StatusContext entries). */
export function parseStatusCheckRollup(stdout: string): PrCheck[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return parsePrChecks(stdout);
  if (parsed === null || typeof parsed !== "object") return null;
  const rollup = (parsed as Record<string, unknown>).statusCheckRollup;
  if (!Array.isArray(rollup)) return null;
  const checks: PrCheck[] = [];
  for (const raw of rollup) {
    if (raw === null || typeof raw !== "object") continue;
    checks.push(rollupEntryToCheck(raw as Record<string, unknown>));
  }
  return checks;
}

function classifyCheck(check: PrCheck): "pass" | "fail" | "pending" {
  const bucket = check.bucket.trim().toLowerCase();
  if (bucket === "pass" || bucket === "skipping") return "pass";
  if (bucket === "fail" || bucket === "cancel") return "fail";
  if (bucket === "pending") return "pending";
  const state = check.state.trim().toLowerCase();
  if (state === "success" || state === "neutral" || state === "skipped") return "pass";
  if (
    state === "failure" ||
    state === "error" ||
    state === "cancelled" ||
    state === "timed_out" ||
    state === "action_required" ||
    state === "startup_failure"
  ) {
    return "fail";
  }
  return "pending";
}

export function evaluatePrChecks(checks: readonly PrCheck[]): PrChecksEvaluation {
  const failed = checks.filter((check) => classifyCheck(check) === "fail");
  const pending = checks.filter((check) => classifyCheck(check) === "pending");
  if (failed.length > 0) return { status: "red", failed, pending };
  if (checks.length === 0 || pending.length > 0) return { status: "pending", failed, pending };
  return { status: "green", failed: [], pending: [] };
}

export interface PrGateState {
  ciStatus: PrCheckStatus;
  failedChecks: PrCheck[];
  sonarGate: string | null;
  failingConditions: SonarGateCondition[];
  sonarIssues: SonarIssue[];
  timedOut: boolean;
}

export interface WaitForPrGateOptions {
  runner: CommandRunner;
  sonar: SonarService;
  prNumber: number;
  worktreePath: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  commandTimeoutMs: number;
  clock: Clock;
  sleeper: Sleeper;
}

async function loadFailureDetails(
  sonar: SonarService,
  prNumber: number,
  state: PrGateState
): Promise<void> {
  if (state.sonarGate !== null && state.sonarGate !== "OK" && sonar.qualityGateDetails !== undefined) {
    const details = await sonar.qualityGateDetails(prNumber).catch(() => ({ status: null, conditions: [] }));
    state.failingConditions = details.conditions.filter((condition) => condition.status !== "OK");
  }
  const issues = sonar.pullRequestIssues
    ? await sonar.pullRequestIssues(prNumber).catch(() => ({ available: false, count: 0, issues: [] }))
    : await sonar.openIssues().catch(() => ({ available: false, count: 0, issues: [] }));
  state.sonarIssues = issues.issues;
}

/** Polls `gh pr checks` and the SonarCloud quality gate, bounded by timeoutMs. */
export async function waitForPrGate(options: WaitForPrGateOptions): Promise<PrGateState> {
  const timeoutMs = options.timeoutMs ?? PR_CHECK_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? PR_CHECK_POLL_INTERVAL_MS;
  const deadline = options.clock.now().getTime() + timeoutMs;
  const maxPolls = Math.max(1, Math.ceil(timeoutMs / Math.max(1, pollIntervalMs)) + 1);
  const state: PrGateState = {
    ciStatus: "pending",
    failedChecks: [],
    sonarGate: null,
    failingConditions: [],
    sonarIssues: [],
    timedOut: false
  };

  for (let poll = 0; poll < maxPolls; poll += 1) {
    const result = await options.runner.run({
      command: "gh",
      args: ["pr", "view", String(options.prNumber), "--json", "statusCheckRollup"],
      cwd: options.worktreePath,
      timeoutMs: options.commandTimeoutMs
    });
    const checks = parseStatusCheckRollup(result.stdout);
    if (checks !== null) {
      const evaluated = evaluatePrChecks(checks);
      state.ciStatus = evaluated.status;
      state.failedChecks = evaluated.failed;
    }
    const gate = await options.sonar.qualityGate(options.prNumber).catch(() => null);
    state.sonarGate = gate;
    const red = state.ciStatus === "red" || (gate !== null && gate !== "OK");
    if (state.ciStatus !== "pending" && gate !== null) {
      if (red) await loadFailureDetails(options.sonar, options.prNumber, state);
      return state;
    }
    const remaining = deadline - options.clock.now().getTime();
    if (remaining <= 0) {
      state.timedOut = true;
      if (red) await loadFailureDetails(options.sonar, options.prNumber, state);
      return state;
    }
    await options.sleeper.sleep(Math.min(pollIntervalMs, Math.max(1, remaining)));
  }
  state.timedOut = true;
  return state;
}

export interface PostShipFixPromptOptions {
  item: BacklogItem;
  prNumber: number;
  round: number;
  ciStatus: PrCheckStatus;
  failedChecks: readonly PrCheck[];
  sonarGate: string | null;
  failingConditions: readonly SonarGateCondition[];
  sonarIssues: readonly SonarIssue[];
}

function checkLine(check: PrCheck): string {
  const parts = [`${check.name || "check"}: ${check.state || check.bucket || "failed"}`];
  if (check.description !== "") parts.push(check.description);
  if (check.link !== "") parts.push(check.link);
  return `- ${parts.join(" — ")}`;
}

function conditionLine(condition: SonarGateCondition): string {
  const actual = condition.actualValue ?? "unknown";
  const threshold = condition.errorThreshold ?? "unknown";
  const comparator = condition.comparator ?? "";
  return `- ${condition.metricKey || "condition"}: ${condition.status} (actual ${actual}${comparator !== "" ? ` ${comparator} threshold ${threshold}` : `, threshold ${threshold}`})`;
}

function issueLine(issue: SonarIssue): string {
  const key = issue.key !== "" ? ` (${issue.key})` : "";
  return `- [${issue.severity}] ${issue.message || "issue"}${key}`;
}

export function buildPostShipFixPrompt(options: PostShipFixPromptOptions): string {
  const checks =
    options.failedChecks.length > 0
      ? options.failedChecks.map(checkLine).join("\n")
      : "- (no failing CI checks reported)";
  const conditions =
    options.failingConditions.length > 0
      ? options.failingConditions.map(conditionLine).join("\n")
      : `- (no failing quality gate conditions reported; gate status: ${options.sonarGate ?? "unavailable"})`;
  const issues =
    options.sonarIssues.length > 0
      ? options.sonarIssues.map(issueLine).join("\n")
      : "- (no open SonarQube issues reported on the pull request)";
  return `Pull request #${options.prNumber} for backlog ${options.item.id} (${options.item.title}) is red after shipping. This is fix round ${options.round}.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: ${options.ciStatus})
${checks}

## Failing SonarQube quality gate conditions (gate: ${options.sonarGate ?? "unavailable"})
${conditions}

## Open SonarQube issues on the pull request
${issues}

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.`;
}

/** Resume the original ship session when available. Detached catch-ups use a fresh session. */
export async function runFixRound(deps: CrewDependencies, options: {
  worktreePath: string;
  runDir: string;
  name: string;
  prompt: string;
  sessionId?: string;
}) {
  const promptFile = join(options.runDir, "tasks", options.name + ".md");
  await writeTaskFile(promptFile, options.prompt);
  return buildItem({
    runner: deps.tirionRunner,
    worktreePath: options.worktreePath,
    sessionId: options.sessionId ?? deps.newSessionId?.() ?? randomUUID(),
    resume: options.sessionId !== undefined,
    timeoutSeconds: deps.config.timeouts.tirionSeconds,
    maxModelRequests: deps.config.tirionMaxModelRequests,
    resultFile: join(options.runDir, "results", options.name + ".json"),
    taskFile: promptFile,
    promptFile,
    env: deps.env,
    clock: deps.clock,
    startedAt: deps.clock.now(),
    redactor: deps.redactor
  });
}
