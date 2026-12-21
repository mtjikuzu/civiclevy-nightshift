import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { CommandRunner } from "./command.js";
import type { Clock } from "./clock.js";
import { createRedactor, type Redactor } from "./redact.js";
import type { BuildResult } from "./types.js";

export const TIRION_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "DEEPSEEK_API_KEY",
  "COMMANDCODE_API_KEY",
  "SONARQUBE_TOKEN",
  "CIVICLEVY_TEST_DATABASE_URL"
] as const;

/** Explicit environment allowlist handed to the supervised Tirion child. */
export function buildTirionEnv(env: Record<string, string | undefined>): Record<string, string> {
  const allowed: Record<string, string> = {};
  for (const name of TIRION_ENV_ALLOWLIST) {
    const value = env[name];
    if (typeof value === "string" && value !== "") allowed[name] = value;
  }
  return allowed;
}

export interface TirionArgsOptions {
  worktreePath: string;
  sessionId: string;
  timeoutSeconds: number;
  resultFile: string;
  taskFile: string;
  promptFile: string;
  resume: boolean;
  maxModelRequests: number;
}

/** Command shape of the working hand launcher, with resume flags on a retry or restart. */
export function buildTirionArgs(options: TirionArgsOptions): string[] {
  return [
    "-C",
    options.worktreePath,
    "--access",
    "workspace",
    "--allow-network",
    "--prompt-permission-mode",
    "allow-and-record",
    "--no-memory-auto-save",
    "--max-model-requests",
    String(options.maxModelRequests),
    ...(options.resume
      ? ["--resume", options.sessionId, "--resume-existing"]
      : ["--session-id", options.sessionId]),
    "--timeout",
    String(options.timeoutSeconds),
    "--format",
    "text",
    "--result-file",
    options.resultFile,
    "--prompt",
    `@${options.promptFile}`
  ];
}

export interface ParsedTirionResult {
  costUsd: number;
  outcomeStatus: string;
  exitClassification: string;
  toolCalls: unknown;
  finalText: string;
  outcomeReason: string;
  error: string;
}

/**
 * True when the result shows Tirion stopped at the model-request cap. Real Tirion
 * reports exit_classification "incomplete" with outcome.reason "step_limit" and/or
 * text such as "stopped at the model-request limit (250 of 250 model requests)".
 */
export function detectRequestCapReached(
  result: Pick<ParsedTirionResult, "exitClassification" | "finalText" | "outcomeReason" | "error"> | null
): boolean {
  if (result === null) return false;
  const text = [result.exitClassification, result.finalText, result.outcomeReason, result.error].join("\n");
  return /model[- ]request limit|max[_-]model[_-]requests|stopped at the step limit|\bstep_limit\b/i.test(text);
}

/** Reads cost, exit classification, tool calls, final text and outcome reason from a Tirion result file. */
export function parseTirionResult(raw: unknown): ParsedTirionResult {
  const root = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const usage = root.usage !== null && typeof root.usage === "object" ? (root.usage as Record<string, unknown>) : {};
  const turn = usage.turn !== null && typeof usage.turn === "object" ? (usage.turn as Record<string, unknown>) : {};
  const micros = typeof turn.estimated_usd_micros === "number" ? turn.estimated_usd_micros : 0;
  const tools = root.tools !== null && typeof root.tools === "object" ? (root.tools as Record<string, unknown>) : {};
  const outcome = root.outcome !== null && typeof root.outcome === "object" ? (root.outcome as Record<string, unknown>) : {};
  return {
    costUsd: Math.round((micros / 1_000_000) * 1_000_000) / 1_000_000,
    outcomeStatus: typeof outcome.status === "string" ? outcome.status : "",
    exitClassification: typeof root.exit_classification === "string" ? root.exit_classification : "unknown",
    toolCalls: tools.calls ?? [],
    finalText: typeof root.final_text === "string" ? root.final_text : "",
    outcomeReason: typeof outcome.reason === "string" ? outcome.reason : "",
    error: typeof root.error === "string" ? root.error : ""
  };
}

export async function readTirionResultFile(
  filePath: string,
  readFileImpl: (path: string) => Promise<string> = (path) => readFile(path, "utf8")
): Promise<ParsedTirionResult | null> {
  try {
    const text = await readFileImpl(filePath);
    return parseTirionResult(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

function buildStatus(
  commandResult: { timedOut: boolean; cancelled?: boolean },
  succeeded: boolean
): BuildResult["status"] {
  if (commandResult.timedOut) return "timed_out";
  if (commandResult.cancelled === true) return "cancelled";
  if (succeeded) return "succeeded";
  return "failed";
}

function isPreferredErrorLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("error:") || trimmed.startsWith("tirion: failed");
}

/**
 * Picks the useful part of a failed build's output: lines that start with
 * "error:" or "tirion: failed" when present, otherwise the last 600 characters.
 */
export function extractBuildExcerpt(raw: string): string {
  const preferred = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => isPreferredErrorLine(line));
  if (preferred.length > 0) return preferred.join("\n").slice(0, 600);
  return raw.trim().slice(-600);
}

export async function writeTaskFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

export interface BuildItemOptions {
  runner: CommandRunner;
  worktreePath: string;
  sessionId: string;
  resume: boolean;
  timeoutSeconds: number;
  maxModelRequests: number;
  resultFile: string;
  taskFile: string;
  promptFile: string;
  env: Record<string, string | undefined>;
  clock: Clock;
  startedAt: Date;
  readResultFile?: (filePath: string) => Promise<ParsedTirionResult | null>;
  redactor?: Redactor;
}

/** Runs Tirion headless in the worktree and reads its result file. */
export async function buildItem(options: BuildItemOptions): Promise<BuildResult> {
  const args = buildTirionArgs({
    worktreePath: options.worktreePath,
    sessionId: options.sessionId,
    timeoutSeconds: options.timeoutSeconds,
    resultFile: options.resultFile,
    taskFile: options.taskFile,
    promptFile: options.promptFile,
    resume: options.resume,
    maxModelRequests: options.maxModelRequests
  });

  await mkdir(dirname(options.resultFile), { recursive: true });
  const commandResult = await options.runner.run({
    command: "tirion",
    args,
    cwd: options.worktreePath,
    env: buildTirionEnv(options.env),
    timeoutMs: options.timeoutSeconds * 1000,
    stdin: ""
  });

  const parsed = await (options.readResultFile ?? readTirionResultFile)(options.resultFile);
  const costKnown = parsed !== null && !commandResult.timedOut;
  const requestCapReached = detectRequestCapReached(parsed);
  const durationMs = Math.max(0, options.clock.now().getTime() - options.startedAt.getTime());
  const structuredSuccess =
    parsed !== null && parsed.outcomeStatus === "completed" && parsed.exitClassification === "success";
  const succeeded = !commandResult.timedOut && commandResult.exitCode === 0 && structuredSuccess;
  const status = buildStatus(commandResult, succeeded);

  let excerpt = "";
  if (!succeeded) {
    const redactor = options.redactor ?? createRedactor();
    let raw = commandResult.stderr || commandResult.stdout || `tirion exited with code ${commandResult.exitCode}`;
    if (commandResult.timedOut) raw = `tirion timed out after ${options.timeoutSeconds}s`;
    if (!commandResult.timedOut && commandResult.exitCode === 0) {
      const summary = parsed?.finalText.trim() ?? "";
      raw = summary !== "" ? summary : "tirion did not finish its task (missing completed/success result)";
      excerpt = redactor.redactString(raw).trim().slice(0, 600);
    } else {
      excerpt = extractBuildExcerpt(redactor.redactString(raw));
    }
  }

  return {
    status,
    exitCode: commandResult.exitCode,
    costUsd: costKnown ? (parsed?.costUsd ?? 0) : 0,
    costKnown,
    outcomeStatus: parsed?.outcomeStatus ?? "unknown",
    exitClassification: parsed?.exitClassification ?? "unknown",
    toolCalls: parsed?.toolCalls ?? [],
    finalText: parsed?.finalText ?? "",
    excerpt,
    durationMs,
    requestCapReached,
    maxModelRequests: options.maxModelRequests
  };
}
