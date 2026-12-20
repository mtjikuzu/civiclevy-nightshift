import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { loadBacklogFiles } from "./backlog.js";
import { buildItem, writeTaskFile } from "./build.js";
import { syncCrew } from "./catch-up.js";
import { computeClockOut, formatCatIso, formatNightDate, type Clock, type Sleeper } from "./clock.js";
import type { CommandRunner } from "./command.js";
import { decideGate, type GateDecision } from "./gate.js";
import { buildLedgerFromNights, eventsSpendUsd, isItemFailureEvent, itemSpendUsd, readAllEvents } from "./ledger.js";
import { migrationRule, releaseMigration, reservations, reserveMigration } from "./migration.js";
import { NightLog, type NightLogEntry } from "./night-log.js";
import type { AgentProviderFactory } from "./omega-agent.js";
import { planItem, type PlanDependencies } from "./plan.js";
import {
  buildPostShipFixPrompt,
  runFixRound,
  MAX_POST_SHIP_FIX_ROUNDS,
  PR_CHECK_POLL_INTERVAL_MS,
  PR_CHECK_TIMEOUT_MS,
  waitForPrGate,
  type PrGateState
} from "./post-ship.js";
import { pickItem } from "./pick.js";
import { runPatrol } from "./patrol.js";
import { runReportSummary, writeReportFiles, type ReportAgentRunner } from "./report.js";
import { createRedactor, type Redactor } from "./redact.js";
import { shipItem, type ShipResult } from "./ship.js";
import type { SonarService } from "./sonar.js";
import { acquirePidfile, readCheckpoint, writeCheckpoint } from "./state.js";
import { buildRetryPrompt } from "./task-template.js";
import type {
  BacklogItem as Item,
  BacklogItem,
  BuildResult,
  CheckResult,
  Checkpoint,
  CrewConfig,
  Ledger,
  NightEvent
} from "./types.js";
import { verifyWorktree } from "./verify.js";
import { createFreshWorktree, inspectWorktreeChanges, listRegisteredWorktrees } from "./worktree.js";

export interface CrewPaths {
  repoRoot: string;
  productRepo: string;
  worktreeRoot: string;
  runsDir: string;
  stateFile: string;
  pidFile: string;
}

export interface CrewDependencies {
  config: CrewConfig;
  paths: CrewPaths;
  clock: Clock;
  sleeper: Sleeper;
  runner: CommandRunner;
  tirionRunner: CommandRunner;
  sonar: SonarService;
  redactor: Redactor;
  env: Record<string, string | undefined>;
  providerFactory?: AgentProviderFactory;
  planAgentRunner?: NonNullable<PlanDependencies["agentRunner"]>;
  reportAgentRunner?: ReportAgentRunner;
  loadBacklogImpl?: () => Promise<BacklogItem[]>;
  newSessionId?: () => string;
  pid?: number;
  isAlive?: (pid: number) => boolean;
}

export interface RunCrewOptions {
  hours?: number;
}

export interface RunCrewResult {
  exitCode: number;
  night: string;
  checkpoint: Checkpoint;
}

type SaveFn = (next: Checkpoint) => Promise<Checkpoint>;

interface CrewRuntime {
  deps: CrewDependencies;
  config: CrewConfig;
  paths: CrewPaths;
  clock: Clock;
  night: string;
  runDir: string;
  clockOut: Date;
  log: NightLog;
  backlog: BacklogItem[];
  sessionIdFactory: () => string;
  patrolIntervalMs: number;
  checkpoint: Checkpoint;
  save: SaveFn;
}

interface GateFailureOptions {
  reason: string;
  failedChecks: CheckResult[];
  nextStep: "pick" | "patrol";
  checkBlocked: boolean;
  heartbeatReason: boolean;
}

function freshCheckpoint(night: string, step: Checkpoint["step"], startedAt: string, item?: Item): Checkpoint {
  return {
    night,
    step,
    startedAt,
    updatedAt: startedAt,
    retryCount: 0,
    ...(item !== undefined ? { item } : {})
  };
}

async function loadLedger(runsDir: string): Promise<Ledger> {
  return buildLedgerFromNights(await readAllEvents(runsDir));
}

function failureCount(events: readonly { item: string | null; step: string; outcome: string }[], itemId: string): number {
  return events.filter((event) => event.item === itemId && isItemFailureEvent(event)).length;
}

function reportSummaryOrNull(checkpoint: Checkpoint): string | null {
  const summary = checkpoint.reportSummary;
  if (summary === undefined || summary === "") return null;
  return summary;
}

function isShippedPrEvent(event: NightEvent): event is NightEvent & { item: string; prNumber: number } {
  return (
    event.step === "ship" &&
    event.outcome === "shipped" &&
    typeof event.item === "string" &&
    typeof event.prNumber === "number"
  );
}

async function loadInitialCheckpoint(paths: CrewPaths, night: string, startedAtIso: string): Promise<Checkpoint> {
  const existing = await readCheckpoint(paths.stateFile);
  if (existing?.night === night) return existing;
  const fresh = freshCheckpoint(night, "pick", startedAtIso);
  await writeCheckpoint(paths.stateFile, fresh);
  return fresh;
}

export async function resolveBacklog(deps: CrewDependencies, paths: CrewPaths): Promise<BacklogItem[]> {
  if (deps.loadBacklogImpl) return deps.loadBacklogImpl();
  return loadBacklogFiles({
    productRepo: paths.productRepo,
    fallbackDir: join(paths.repoRoot, ".ref", "product")
  });
}

async function createCrewRuntime(
  deps: CrewDependencies,
  night: string,
  runDir: string,
  clockOut: Date,
  initial: Checkpoint
): Promise<CrewRuntime> {
  const log = new NightLog(join(runDir, "events.jsonl"), deps.redactor, deps.clock);
  const runtime: CrewRuntime = {
    deps,
    config: deps.config,
    paths: deps.paths,
    clock: deps.clock,
    night,
    runDir,
    clockOut,
    log,
    backlog: [],
    sessionIdFactory: deps.newSessionId ?? (() => randomUUID()),
    patrolIntervalMs: deps.config.patrolIntervalMinutes * 60_000,
    checkpoint: initial,
    save: async () => initial
  };
  runtime.backlog = await resolveBacklog(deps, deps.paths);
  runtime.save = async (next: Checkpoint): Promise<Checkpoint> => {
    const updated: Checkpoint = { ...next, updatedAt: formatCatIso(deps.clock.now()) };
    runtime.checkpoint = updated;
    await writeCheckpoint(deps.paths.stateFile, updated);
    return updated;
  };
  return runtime;
}

async function refreshSonarGates(runtime: CrewRuntime): Promise<void> {
  const preEvents = await runtime.log.read();
  for (const event of preEvents) {
    if (!isShippedPrEvent(event)) continue;
    const gate = await runtime.deps.sonar.qualityGate(event.prNumber).catch(() => null);
    if (typeof gate === "string") {
      await runtime.log.append({
        step: "ship",
        item: event.item,
        outcome: "sonar_gate",
        prNumber: event.prNumber,
        sonarGate: gate
      });
    }
  }
}

async function logReportSummary(runtime: CrewRuntime, active: Checkpoint): Promise<Checkpoint> {
  await refreshSonarGates(runtime);
  const events = await runtime.log.read();
  const reportStarted = runtime.clock.now();
  const summary = await runReportSummary({
    events,
    night: runtime.night,
    config: runtime.config,
    env: runtime.deps.env,
    providerFactory: runtime.deps.providerFactory,
    agentRunner: runtime.deps.reportAgentRunner
  });
  const durationMs = Math.max(0, runtime.clock.now().getTime() - reportStarted.getTime());
  const event: NightLogEntry = {
    step: "report",
    item: null,
    outcome: summary.source,
    summary: summary.summary,
    costUsd: summary.costUsd,
    durationMs
  };
  if (summary.note !== undefined) event.note = summary.note;
  await runtime.log.append(event);
  return runtime.save({
    ...active,
    step: "report",
    reportLogged: true,
    reportSummary: summary.summary ?? "",
    reportSource: summary.source,
    reportCostUsd: summary.costUsd
  });
}

async function writeReportForCheckpoint(
  runtime: CrewRuntime,
  active: Checkpoint
): Promise<Checkpoint> {
  const events = await runtime.log.read();
  const written = await writeReportFiles({
    reportDir: runtime.runDir,
    night: runtime.night,
    events,
    summary: reportSummaryOrNull(active)
  });
  await runtime.log.append({
    step: "report",
    item: null,
    outcome: "written",
    reportMd: written.mdPath,
    reportHtml: written.htmlPath,
    shipped: written.data.shipped.length,
    totalCostUsd: written.data.totalCostUsd
  });
  return runtime.save({ ...active, step: "done" });
}

async function runReportStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  let active = current;
  const events = await runtime.log.read();
  if (!active.reportLogged) {
    const saved = events.find((event) => event.step === "report" &&
      (event.outcome === "agent" || event.outcome === "template"));
    if (saved) {
      active = await runtime.save({
        ...active, reportLogged: true,
        reportSummary: typeof saved.summary === "string" ? saved.summary : "",
        reportSource: saved.outcome === "agent" ? "agent" : "template",
        reportCostUsd: typeof saved.costUsd === "number" ? saved.costUsd : 0
      });
    } else {
      active = await logReportSummary(runtime, active);
    }
  }
  if (events.some((event) => event.step === "report" && event.outcome === "written")) {
    return runtime.save({ ...active, step: "done" });
  }
  return writeReportForCheckpoint(runtime, active);
}

async function finishReportStep(runtime: CrewRuntime, current: Checkpoint): Promise<RunCrewResult> {
  const checkpoint = await runReportStep(runtime, current);
  return { exitCode: 0, night: runtime.night, checkpoint };
}

async function handleDoneStep(runtime: CrewRuntime): Promise<RunCrewResult> {
  const events = await runtime.log.read();
  await writeReportFiles({
    reportDir: runtime.runDir,
    night: runtime.night,
    events,
    summary: reportSummaryOrNull(runtime.checkpoint)
  });
  return { exitCode: 0, night: runtime.night, checkpoint: runtime.checkpoint };
}

function shouldStopForClockOut(runtime: CrewRuntime, current: Checkpoint): boolean {
  if (current.step !== "pick" && current.step !== "patrol") return false;
  return runtime.clock.now().getTime() >= runtime.clockOut.getTime();
}

async function enterReportStep(runtime: CrewRuntime, current: Checkpoint): Promise<RunCrewResult> {
  const reportCp = await runtime.save({
    ...freshCheckpoint(runtime.night, "report", current.startedAt),
    reportLogged: false
  });
  const done = await runReportStep(runtime, reportCp);
  return { exitCode: 0, night: runtime.night, checkpoint: done };
}

async function pickStep(runtime: CrewRuntime, current: Checkpoint): Promise<void> {
  const { config, log, paths, backlog, night } = runtime;
  const siblings = await syncCrew(runtime);
  if (config.sharedInfrastructure.length && !siblings.available) {
    // Discovery failed. Do not dispatch a standalone change without knowing what is open.
    await runtime.save(freshCheckpoint(night, "patrol", current.startedAt));
    return;
  }
  const live = await reservations(runtime.deps);
  const events = await log.read();
  const spend = eventsSpendUsd(events);
  if (spend >= config.budgets.nightlyUsd) {
    await log.append({
      step: "pick",
      item: null,
      outcome: "spend_cap",
      spendUsd: spend,
      capUsd: config.budgets.nightlyUsd
    });
    await runtime.save(freshCheckpoint(night, "patrol", current.startedAt));
    return;
  }
  const ledger = await loadLedger(paths.runsDir);
  const deferred = events.flatMap((event) =>
    event.step === "ship" && event.outcome === "deferred" && event.item ? [event.item] : []);
  const failedTonight = new Map<string, string>();
  for (const event of events) {
    if (event.item === null || !isItemFailureEvent(event) || failedTonight.has(event.item)) continue;
    const reason = typeof event.reason === "string" && event.reason !== "" ? event.reason : event.outcome;
    failedTonight.set(event.item, reason);
  }
  const result = pickItem({
    items: backlog,
    completed: [...config.completedItems, ...siblings.merged],
    sharedInfrastructure: config.sharedInfrastructure,
    inFlight: [...siblings.inFlight, ...deferred, ...live.map((row) => row.item)],
    ledger,
    maxFailures: config.maxItemFailures,
    failedTonight
  });
  for (const blocked of result.newlyBlocked) {
    await log.append({ step: "pick", item: blocked.id, outcome: "blocked", reason: blocked.reason });
  }
  if (result.picked === null) {
    await log.append({ step: "pick", item: null, outcome: "none", skipped: result.skipped });
    await log.heartbeat(null, {
      phase: "pick",
      spendUsd: spend,
      capUsd: config.budgets.nightlyUsd
    });
    await runtime.save(freshCheckpoint(night, "patrol", current.startedAt));
    return;
  }
  const item = result.picked;
  await log.append({
    step: "pick",
    item: item.id,
    outcome: "picked",
    title: item.title,
    skipped: result.skipped
  });
  await runtime.save({
    ...freshCheckpoint(night, "plan", current.startedAt, item),
    item
  });
}

async function planStep(runtime: CrewRuntime, current: Checkpoint): Promise<void> {
  const item = current.item;
  if (!item) throw new Error("checkpoint step plan has no item");
  const { config, deps, clock, paths, log, night } = runtime;
  const branch = `night/${item.id.toLowerCase()}`;
  const worktreePath = join(paths.worktreeRoot, item.id.toLowerCase());
  const planStarted = clock.now();
  const planned = await planItem({
    item,
    config,
    env: deps.env,
    worktreePath,
    branch,
    productRepo: config.productRepo,
    providerFactory: deps.providerFactory,
    agentRunner: deps.planAgentRunner
  });
  const durationMs = Math.max(0, clock.now().getTime() - planStarted.getTime());
  const event: NightLogEntry = {
    step: "plan",
    item: item.id,
    outcome: planned.source,
    costUsd: planned.costUsd,
    durationMs
  };
  if (planned.note !== undefined) event.note = planned.note;
  await log.append(event);
  await runtime.save({
    ...freshCheckpoint(night, "build", current.startedAt, item),
    item,
    task: planned.task,
    planSource: planned.source,
    planCostUsd: planned.costUsd,
    branch,
    worktreePath
  });
}

interface BuildWorktree {
  active: Checkpoint;
  worktreePath: string;
}

async function ensureBuildWorktree(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  branch: string
): Promise<BuildWorktree> {
  const fallbackPath = join(runtime.paths.worktreeRoot, item.id.toLowerCase());
  if (current.worktreeCreated === true) {
    return { active: current, worktreePath: current.worktreePath ?? fallbackPath };
  }
  const ledger = await loadLedger(runtime.paths.runsDir);
  const ledgerBranches = ledger.shippedOrder.map((id) => `night/${id.toLowerCase()}`);
  const wtStarted = runtime.clock.now();
  const wt = await createFreshWorktree({
    runner: runtime.deps.runner,
    repoPath: runtime.paths.productRepo,
    worktreeRoot: runtime.paths.worktreeRoot,
    itemId: item.id,
    branch,
    ledgerBranches,
    standalone: runtime.config.sharedInfrastructure.includes(item.id),
    timeoutMs: runtime.config.timeouts.commandSeconds * 1000
  });
  await runtime.log.append({
    step: "build",
    item: item.id,
    outcome: "worktree_created",
    worktreePath: wt.path,
    branch: wt.branch,
    mergedBranches: wt.mergedBranches,
    durationMs: Math.max(0, runtime.clock.now().getTime() - wtStarted.getTime())
  });
  const active = await runtime.save({
    ...current,
    step: "build",
    branch,
    worktreePath: wt.path,
    worktreeCreated: true
  });
  return { active, worktreePath: wt.path };
}

interface TirionLaunch {
  active: Checkpoint;
  sessionId: string;
  alreadyLaunched: boolean;
}

async function recordSessionBeforeLaunch(
  runtime: CrewRuntime,
  active: Checkpoint,
  item: Item,
  taskFile: string,
  resultFile: string
): Promise<TirionLaunch> {
  if (active.buildLaunched === true) {
    const existingId = active.sessionId;
    if (existingId === undefined) {
      throw new Error("checkpoint has buildLaunched without a session id");
    }
    const next = await runtime.save({
      ...active,
      step: "build",
      taskFile,
      resultFile,
      buildStartedAt: formatCatIso(runtime.clock.now())
    });
    return { active: next, sessionId: existingId, alreadyLaunched: true };
  }
  const sessionId = runtime.sessionIdFactory();
  await writeTaskFile(taskFile, active.task ?? "");
  const next = await runtime.save({
    ...active,
    step: "build",
    taskFile,
    resultFile,
    sessionId,
    buildLaunched: true,
    buildStartedAt: formatCatIso(runtime.clock.now())
  });
  await runtime.log.append({
    step: "build",
    item: item.id,
    outcome: "session_recorded",
    sessionId
  });
  return { active: next, sessionId, alreadyLaunched: false };
}

async function logBuildEvent(
  runtime: CrewRuntime,
  item: Item,
  build: BuildResult,
  sessionId: string,
  resumed: boolean,
  reason: string | null
): Promise<void> {
  let outcome: string = build.status;
  if (build.requestCapReached) outcome = "request_cap";
  const event: NightLogEntry = {
    step: "build",
    item: item.id,
    outcome,
    maxModelRequests: build.maxModelRequests,
    costKnown: build.costKnown,
    durationMs: build.durationMs,
    sessionId,
    resumed,
    outcomeStatus: build.outcomeStatus,
    exitClassification: build.exitClassification,
    toolCalls: build.toolCalls
  };
  if (build.requestCapReached) event.count = build.maxModelRequests;
  if (build.costKnown) event.costUsd = build.costUsd;
  if (build.excerpt !== "") event.excerpt = build.excerpt;
  if (reason !== null && reason !== "") event.reason = reason;
  await runtime.log.append(event);
}

function buildFailureReason(build: BuildResult): string | null {
  if (build.requestCapReached) return `stopped at the ${build.maxModelRequests}-request limit`;
  if (build.status === "succeeded") return null;
  if (build.excerpt !== "") return build.excerpt;
  if (build.status === "timed_out") return "tirion timed out";
  if (build.status === "cancelled") return "tirion cancelled";
  return `tirion exited with code ${build.exitCode}`;
}

async function recordBuildFailure(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  reason: string
): Promise<void> {
  await releaseMigration(runtime.deps, item.id);
  const events = await runtime.log.read();
  if (failureCount(events, item.id) >= runtime.config.maxItemFailures) {
    await runtime.log.append({ step: "pick", item: item.id, outcome: "blocked", reason });
  }
  await runtime.log.heartbeat(item.id, {
    phase: "cycle_end",
    outcome: "failed",
    spendUsd: eventsSpendUsd(events),
    capUsd: runtime.config.budgets.nightlyUsd,
    reason
  });
  await runtime.save(freshCheckpoint(runtime.night, "pick", current.startedAt));
}

function finalSummaryExcerpt(build: BuildResult, redactor: Redactor): string {
  const text = build.finalText.trim();
  if (text === "") return "";
  return redactor.redactString(text).replace(/\s+/g, " ").trim().slice(0, 600);
}

async function enforceBuildChanges(
  runtime: CrewRuntime,
  worktreePath: string,
  build: BuildResult,
  beforeWorktrees: string[] | null
): Promise<{ build: BuildResult; failureReason: string | null }> {
  const timeoutMs = runtime.config.timeouts.commandSeconds * 1000;
  let next = build;
  let failureReason = buildFailureReason(build);
  if (failureReason === null) {
    const inspection = await inspectWorktreeChanges({
      runner: runtime.deps.runner,
      worktreePath,
      timeoutMs
    });
    if (!inspection.ok) {
      const summary = finalSummaryExcerpt(build, runtime.deps.redactor);
      if (inspection.reason === "build produced no changes") {
        failureReason = summary !== "" ? `build produced no changes: ${summary}` : "build produced no changes";
      } else {
        failureReason = inspection.reason ?? "worktree changes are not shippable";
      }
      next = { ...next, status: "failed", excerpt: failureReason ?? "build failed" };
    }
  }
  const afterWorktrees = await listRegisteredWorktrees({
    runner: runtime.deps.runner,
    repoPath: worktreePath,
    timeoutMs
  });
  if (beforeWorktrees !== null && afterWorktrees !== null) {
    const added = afterWorktrees.filter((path) => !beforeWorktrees.includes(path));
    if (added.length > 0) {
      const worktreeReason = `build registered new git worktrees: ${added.join(", ")}`;
      failureReason = failureReason === null ? worktreeReason : `${failureReason}; ${worktreeReason}`;
      next = { ...next, status: "failed", excerpt: next.excerpt !== "" ? next.excerpt : worktreeReason };
    }
  }
  return { build: next, failureReason };
}

async function buildStep(runtime: CrewRuntime, current: Checkpoint): Promise<void> {
  const item = current.item;
  if (!item) throw new Error("checkpoint step build has no item");
  const branch = current.branch ?? `night/${item.id.toLowerCase()}`;
  const worktree = await ensureBuildWorktree(runtime, current, item, branch);
  let active = worktree.active;
  if (!active.migration) {
    const migration = await reserveMigration(runtime.deps, item.id);
    active = await runtime.save({ ...active, migration, task: `${active.task ?? ""}\n\n${migrationRule(migration)}` });
  }
  const taskFile = active.taskFile ?? join(runtime.runDir, "tasks", `${item.id}-task.md`);
  const resultFile =
    active.resultFile ?? join(runtime.runDir, "results", `${item.id}-attempt-${active.retryCount + 1}.json`);
  const launch = await recordSessionBeforeLaunch(runtime, active, item, taskFile, resultFile);
  let promptFile = taskFile;
  if (launch.alreadyLaunched && launch.active.retryPromptFile) {
    promptFile = launch.active.retryPromptFile;
  }
  const startedAt = launch.active.buildStartedAt !== undefined ? new Date(launch.active.buildStartedAt) : runtime.clock.now();
  const beforeWorktrees = await listRegisteredWorktrees({
    runner: runtime.deps.runner,
    repoPath: worktree.worktreePath,
    timeoutMs: runtime.config.timeouts.commandSeconds * 1000
  });
  const rawBuild = await buildItem({
    runner: runtime.deps.tirionRunner,
    worktreePath: worktree.worktreePath,
    sessionId: launch.sessionId,
    resume: launch.alreadyLaunched,
    timeoutSeconds: runtime.config.timeouts.tirionSeconds,
    maxModelRequests: runtime.config.tirionMaxModelRequests,
    resultFile,
    taskFile,
    promptFile,
    env: runtime.deps.env,
    clock: runtime.clock,
    startedAt,
    redactor: runtime.deps.redactor
  });
  const enforced = await enforceBuildChanges(runtime, worktree.worktreePath, rawBuild, beforeWorktrees);
  await logBuildEvent(
    runtime,
    item,
    enforced.build,
    launch.sessionId,
    launch.alreadyLaunched,
    enforced.failureReason
  );
  if (enforced.failureReason !== null) {
    await recordBuildFailure(runtime, current, item, enforced.failureReason);
    return;
  }
  await runtime.save({ ...launch.active, step: "verify", buildResult: enforced.build });
}

async function verifyStep(runtime: CrewRuntime, current: Checkpoint): Promise<void> {
  const item = current.item;
  if (!item || !current.worktreePath) throw new Error("checkpoint step verify is incomplete");
  const verify = await verifyWorktree({
    runner: runtime.deps.runner,
    worktreePath: current.worktreePath,
    commandTimeoutMs: runtime.config.timeouts.commandSeconds * 1000,
    item,
    clock: runtime.clock
  });
  await runtime.log.append({
    step: "verify",
    item: item.id,
    outcome: verify.passed ? "passed" : "failed",
    durationMs: verify.durationMs,
    testCount: verify.testCount,
    checks: verify.checks
  });
  await runtime.save({ ...current, step: "gate", verify });
}

async function recordGateFailure(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  options: GateFailureOptions
): Promise<void> {
  await releaseMigration(runtime.deps, item.id);
  await runtime.log.append({
    step: "gate",
    item: item.id,
    outcome: "failed",
    reason: options.reason,
    failedChecks: options.failedChecks
  });
  const events = await runtime.log.read();
  if (options.checkBlocked && failureCount(events, item.id) >= runtime.config.maxItemFailures) {
    await runtime.log.append({ step: "pick", item: item.id, outcome: "blocked", reason: options.reason });
  }
  const heartbeat: Record<string, unknown> = {
    phase: "cycle_end",
    outcome: "failed",
    spendUsd: eventsSpendUsd(events),
    capUsd: runtime.config.budgets.nightlyUsd
  };
  if (options.heartbeatReason) heartbeat.reason = options.reason;
  await runtime.log.heartbeat(item.id, heartbeat);
  await runtime.save(freshCheckpoint(runtime.night, options.nextStep, current.startedAt));
}

async function scheduleGateRetry(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  decision: GateDecision
): Promise<void> {
  const retryAttempt = current.retryCount + 1;
  const retryPrompt = buildRetryPrompt(item, decision.failedChecks);
  const retryPromptFile = join(runtime.runDir, "tasks", `${item.id}-retry-${retryAttempt}.md`);
  const rule = current.migration ? migrationRule(current.migration) : "";
  await writeTaskFile(retryPromptFile, retryPrompt + rule);
  await runtime.log.append({
    step: "gate",
    item: item.id,
    outcome: "retry",
    reason: decision.reason,
    failedChecks: decision.failedChecks
  });
  await runtime.save({
    ...current,
    step: "build",
    retryCount: retryAttempt,
    retryPromptFile,
    resultFile: join(runtime.runDir, "results", `${item.id}-attempt-${retryAttempt + 1}.json`),
    buildResult: undefined,
    verify: undefined,
    buildStartedAt: undefined
  });
}

async function gateStep(runtime: CrewRuntime, current: Checkpoint): Promise<void> {
  const item = current.item;
  const verify = current.verify;
  if (!item || !verify) throw new Error("checkpoint step gate is incomplete");
  const buildResult = current.buildResult;
  if (buildResult?.requestCapReached) {
    await recordGateFailure(runtime, current, item, {
      reason: `stopped at the ${buildResult.maxModelRequests}-request limit`,
      failedChecks: [],
      nextStep: "pick",
      checkBlocked: true,
      heartbeatReason: true
    });
    return;
  }
  const decision = decideGate({ verify, retryCount: current.retryCount });
  if (decision.action === "ship") {
    await runtime.log.append({ step: "gate", item: item.id, outcome: "passed", reason: decision.reason });
    await runtime.save({ ...current, step: "ship" });
    return;
  }
  if (decision.action === "retry") {
    const retrySpend = eventsSpendUsd(await runtime.log.read());
    if (retrySpend >= runtime.config.budgets.nightlyUsd) {
      await recordGateFailure(runtime, current, item, {
        reason: "spend cap reached",
        failedChecks: decision.failedChecks,
        nextStep: "patrol",
        checkBlocked: false,
        heartbeatReason: true
      });
      return;
    }
    await scheduleGateRetry(runtime, current, item, decision);
    return;
  }
  await recordGateFailure(runtime, current, item, {
    reason: decision.reason,
    failedChecks: decision.failedChecks,
    nextStep: "pick",
    checkBlocked: true,
    heartbeatReason: false
  });
}

function validShipCheckpoint(
  checkpoint: Checkpoint
): checkpoint is Checkpoint & {
  item: Item;
  verify: NonNullable<Checkpoint["verify"]>;
  buildResult: NonNullable<Checkpoint["buildResult"]>;
  sessionId: string;
  worktreePath: string;
  branch: string;
} {
  const fields = [
    checkpoint.item,
    checkpoint.verify,
    checkpoint.buildResult,
    checkpoint.sessionId,
    checkpoint.worktreePath,
    checkpoint.branch
  ];
  return fields.every((value) => value !== undefined);
}

async function logShipShipped(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  ship: ShipResult,
  durationMs: number,
  itemCostUsd: number,
  itemCostKnown: boolean
): Promise<void> {
  await runtime.log.append({
    step: "ship",
    item: item.id,
    outcome: "shipped",
    prUrl: ship.prUrl,
    prNumber: ship.prNumber,
    branch: current.branch,
    existing: ship.existing,
    sonarGate: ship.sonarGate,
    testCount: current.verify?.testCount ?? 0,
    itemCostUsd,
    itemCostKnown,
    durationMs
  });
  await runtime.log.heartbeat(item.id, {
    phase: "cycle_end",
    outcome: "shipped",
    spendUsd: eventsSpendUsd(await runtime.log.read()),
    capUsd: runtime.config.budgets.nightlyUsd
  });
}

async function logShipFailed(
  runtime: CrewRuntime,
  item: Item,
  ship: ShipResult,
  durationMs: number
): Promise<void> {
  await releaseMigration(runtime.deps, item.id);
  const reason = ship.reason ?? "ship failed";
  if (ship.deferred) {
    await runtime.log.append({ step: "ship", item: item.id, outcome: "deferred", reason, durationMs });
    return;
  }
  await runtime.log.append({ step: "ship", item: item.id, outcome: "failed", reason, durationMs });
  const events = await runtime.log.read();
  if (failureCount(events, item.id) >= runtime.config.maxItemFailures) {
    await runtime.log.append({ step: "pick", item: item.id, outcome: "blocked", reason });
  }
  await runtime.log.heartbeat(item.id, {
    phase: "cycle_end",
    outcome: "failed",
    spendUsd: eventsSpendUsd(events),
    capUsd: runtime.config.budgets.nightlyUsd
  });
}

function gateIsRed(state: PrGateState): boolean {
  return state.ciStatus === "red" || (state.sonarGate !== null && state.sonarGate !== "OK");
}

function fixTrigger(state: PrGateState): string {
  const ciRed = state.ciStatus === "red";
  const gateRed = state.sonarGate !== null && state.sonarGate !== "OK";
  if (ciRed && gateRed) return "ci_and_sonar";
  if (ciRed) return "ci_checks";
  return "sonar_gate";
}

function checksForLog(state: PrGateState): { name: string; state: string; bucket: string; description: string }[] {
  return state.failedChecks.map((check) => ({
    name: check.name,
    state: check.state,
    bucket: check.bucket,
    description: check.description
  }));
}

function commandFailure(result: { stderr: string; stdout: string; exitCode: number }): string {
  return (result.stderr || result.stdout || `exit code ${result.exitCode}`).trim().slice(0, 500);
}

interface FixPushResult {
  result: "pushed" | "no_changes" | "push_failed" | "build_failed";
  error?: string;
}

async function commitAndPushFix(
  runtime: CrewRuntime,
  worktreePath: string,
  branch: string,
  itemId: string,
  prNumber: number,
  round: number
): Promise<FixPushResult> {
  const timeoutMs = runtime.config.timeouts.commandSeconds * 1000;
  const status = await runtime.deps.runner.run({
    command: "git",
    args: ["-C", worktreePath, "status", "--porcelain"],
    timeoutMs
  });
  if (status.exitCode !== 0) {
    return { result: "push_failed", error: `git status failed: ${commandFailure(status)}` };
  }
  if (status.stdout.trim() === "") return { result: "no_changes" };
  const add = await runtime.deps.runner.run({
    command: "git",
    args: ["-C", worktreePath, "add", "-A"],
    timeoutMs
  });
  if (add.exitCode !== 0) {
    return { result: "push_failed", error: `git add failed: ${commandFailure(add)}` };
  }
  const commit = await runtime.deps.runner.run({
    command: "git",
    args: [
      "-C",
      worktreePath,
      "commit",
      "-m",
      `Fix PR #${prNumber} checks and Sonar findings for ${itemId} (round ${round})`
    ],
    timeoutMs
  });
  if (commit.exitCode !== 0) {
    return { result: "push_failed", error: `git commit failed: ${commandFailure(commit)}` };
  }
  const push = await runtime.deps.runner.run({
    command: "git",
    args: ["-C", worktreePath, "push", "-u", "origin", branch],
    timeoutMs
  });
  if (push.exitCode !== 0) {
    return { result: "push_failed", error: `git push failed: ${commandFailure(push)}` };
  }
  return { result: "pushed" };
}

async function runPostShipChecks(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  prNumber: number,
  worktreePath: string,
  branch: string,
  sessionId: string
): Promise<void> {
  const poll = (): Promise<PrGateState> =>
    waitForPrGate({
      runner: runtime.deps.runner,
      sonar: runtime.deps.sonar,
      prNumber,
      worktreePath,
      timeoutMs: PR_CHECK_TIMEOUT_MS,
      pollIntervalMs: PR_CHECK_POLL_INTERVAL_MS,
      commandTimeoutMs: runtime.config.timeouts.commandSeconds * 1000,
      clock: runtime.clock,
      sleeper: runtime.deps.sleeper
    });
  const started = runtime.clock.now();
  let state = await poll();
  let rounds = 0;
  for (let round = 1; round <= MAX_POST_SHIP_FIX_ROUNDS && gateIsRed(state); round += 1) {
    rounds = round;
    const before = state;
    const fixStarted = runtime.clock.now();
    const build = await runFixRound(runtime.deps, {
      runDir: runtime.runDir, worktreePath, sessionId,
      name: `${item.id}-fix-${round}`,
      prompt: buildPostShipFixPrompt({ item, prNumber, round, ...before })
    });
    const push: FixPushResult =
      build.status === "succeeded"
        ? await commitAndPushFix(runtime, worktreePath, branch, item.id, prNumber, round)
        : { result: "build_failed", error: buildFailureReason(build) ?? "fix build failed" };
    const durationMs = Math.max(0, runtime.clock.now().getTime() - fixStarted.getTime());
    state = await poll();
    const event: NightLogEntry = {
      step: "ship",
      item: item.id,
      outcome: "fix_round",
      round,
      prNumber,
      trigger: fixTrigger(before),
      result: push.result,
      pushed: push.result === "pushed",
      buildStatus: build.status,
      buildExitClassification: build.exitClassification,
      costKnown: build.costKnown,
      durationMs,
      failedChecks: checksForLog(before),
      failingConditions: before.failingConditions,
      sonarIssueKeys: before.sonarIssues.map((issue) => issue.key),
      ciStatus: state.ciStatus,
      sonarGate: state.sonarGate,
      timedOut: state.timedOut
    };
    if (build.costKnown) event.costUsd = build.costUsd;
    if (push.error !== undefined) event.reason = push.error;
    await runtime.log.append(event);
  }
  await runtime.log.append({
    step: "ship",
    item: item.id,
    outcome: "final_gate",
    prNumber,
    ciStatus: state.ciStatus,
    sonarGate: state.sonarGate,
    failedChecks: checksForLog(state),
    rounds,
    timedOut: state.timedOut,
    durationMs: Math.max(0, runtime.clock.now().getTime() - started.getTime())
  });
}

async function shipStep(runtime: CrewRuntime, current: Checkpoint): Promise<void> {
  if (!validShipCheckpoint(current)) throw new Error("checkpoint step ship is incomplete");
  const { item, verify, buildResult, sessionId, worktreePath, branch } = current;
  const shipStarted = runtime.clock.now();
  const itemEvents = await runtime.log.read();
  // The shipment is durable before post-ship fixes start. A fix may already
  // have changed the remote branch, even if its result never reached the log.
  const shipped = itemEvents.find((event) => event.step === "ship" && event.outcome === "shipped"
    && event.item === item.id && event.branch === branch);
  if (shipped) {
    const finished = itemEvents.some((event) => event.step === "ship" && event.item === item.id &&
      event.prNumber === shipped.prNumber && (event.outcome === "final_gate" || event.outcome === "deferred"));
    if (!finished) {
      await runtime.log.append({
        step: "ship", item: item.id, outcome: "deferred", prNumber: shipped.prNumber,
        reason: "Post-ship checks interrupted. Review the branch and checks before retrying fixes."
      });
    }
    await runtime.save(freshCheckpoint(runtime.night, "pick", current.startedAt));
    return;
  }
  const itemCostUsd = itemSpendUsd(itemEvents, item.id);
  const itemCostKnown = !itemEvents.some((event) => event.item === item.id && event.costKnown === false);
  const ship = await shipItem({
    runner: runtime.deps.runner,
    item,
    worktreePath,
    branch,
    timeoutMs: runtime.config.timeouts.commandSeconds * 1000,
    verify,
    buildResult,
    itemCostUsd,
    itemCostKnown,
    sessionId,
    planSource: current.planSource ?? "template",
    sonar: runtime.deps.sonar,
    redactor: runtime.deps.redactor
  });
  const durationMs = Math.max(0, runtime.clock.now().getTime() - shipStarted.getTime());
  if (ship.shipped) {
    await logShipShipped(runtime, current, item, ship, durationMs, itemCostUsd, itemCostKnown);
    if (ship.prNumber !== null) {
      await runPostShipChecks(runtime, current, item, ship.prNumber, worktreePath, branch, sessionId);
    }
  } else {
    await logShipFailed(runtime, item, ship, durationMs);
  }
  await runtime.save(freshCheckpoint(runtime.night, "pick", current.startedAt));
}

async function patrolStep(runtime: CrewRuntime, current: Checkpoint): Promise<void> {
  if (current.patrolRanAt && (runtime.config.sharedInfrastructure.length || (await syncCrew(runtime)).changed)) {
    await runtime.save(freshCheckpoint(runtime.night, "pick", current.startedAt));
    return;
  }
  const patrol = await runPatrol({
    runner: runtime.deps.runner,
    sonar: runtime.deps.sonar,
    repoPath: runtime.paths.productRepo,
    worktreeRoot: runtime.paths.worktreeRoot,
    timeoutMs: runtime.config.timeouts.commandSeconds * 1000,
    clock: runtime.clock
  });
  const events = await runtime.log.read();
  const event: NightLogEntry = {
    step: "patrol",
    item: null,
    outcome: "heartbeat",
    testOutcome: patrol.testOutcome,
    testExcerpt: patrol.testExcerpt,
    sonarIssues: patrol.sonarIssueCount,
    sonarAvailable: patrol.sonarAvailable,
    sonarIssuesDetail: patrol.sonarIssues,
    durationMs: patrol.durationMs,
    spendUsd: eventsSpendUsd(events),
    capUsd: runtime.config.budgets.nightlyUsd
  };
  if (patrol.sonarError !== undefined) event.sonarError = patrol.sonarError;
  await runtime.log.append(event);
  await runtime.save({
    ...current,
    step: "patrol",
    patrolRanAt: formatCatIso(runtime.clock.now())
  });
  const remainingMs = runtime.clockOut.getTime() - runtime.clock.now().getTime();
  if (remainingMs > 0) {
    await runtime.deps.sleeper.sleep(Math.min(runtime.patrolIntervalMs, remainingMs));
  }
}

async function dispatchStep(runtime: CrewRuntime, current: Checkpoint): Promise<null> {
  switch (current.step) {
    case "pick":
      await pickStep(runtime, current);
      return null;
    case "plan":
      await planStep(runtime, current);
      return null;
    case "build":
      await buildStep(runtime, current);
      return null;
    case "verify":
      await verifyStep(runtime, current);
      return null;
    case "gate":
      await gateStep(runtime, current);
      return null;
    case "ship":
      await shipStep(runtime, current);
      return null;
    case "patrol":
      await patrolStep(runtime, current);
      return null;
    default:
      throw new Error(`Unknown checkpoint step: ${String(current.step)}`);
  }
}

async function runRuntimeLoop(runtime: CrewRuntime): Promise<RunCrewResult> {
  while (true) {
    const current = runtime.checkpoint;
    if (current.step === "done") return handleDoneStep(runtime);
    if (current.step === "report") return finishReportStep(runtime, current);
    if (shouldStopForClockOut(runtime, current)) return enterReportStep(runtime, current);
    await dispatchStep(runtime, current);
  }
}

/** Runs one night: pick/plan/build/verify/gate/ship cycles, patrol until clock-out, then report. */
export async function runCrewNight(deps: CrewDependencies, options: RunCrewOptions = {}): Promise<RunCrewResult> {
  const { config, paths, clock } = deps;
  const startedNow = clock.now();
  const night = formatNightDate(startedNow);
  const clockOut = computeClockOut({
    now: startedNow,
    env: deps.env,
    hours: options.hours,
    defaultHours: config.defaultHours
  });
  const runDir = join(paths.runsDir, night);
  const pidHandle = await acquirePidfile({
    pidFile: paths.pidFile,
    pid: deps.pid ?? process.pid,
    isAlive: deps.isAlive
  });
  try {
    const initial = await loadInitialCheckpoint(paths, night, formatCatIso(startedNow));
    const runtime = await createCrewRuntime(deps, night, runDir, clockOut, initial);
    return await runRuntimeLoop(runtime);
  } finally {
    await pidHandle.release();
  }
}

/** Builds paths relative to the nightshift repository root. */
export function createCrewPaths(options: {
  repoRoot: string;
  productRepo: string;
  worktreeRoot: string;
}): CrewPaths {
  return {
    repoRoot: options.repoRoot,
    productRepo: options.productRepo,
    worktreeRoot: options.worktreeRoot,
    runsDir: join(options.repoRoot, "runs"),
    stateFile: join(options.repoRoot, "state", "night.json"),
    pidFile: join(options.repoRoot, "state", "crew.pid")
  };
}

export function createCrewRedactor(env: Record<string, string | undefined>): Redactor {
  return createRedactor({
    knownSecrets: [env.DEEPSEEK_API_KEY, env.OPENFERENCE_API_KEY, env.SONAR_TOKEN, env.GH_TOKEN, env.GITHUB_TOKEN]
  });
}
