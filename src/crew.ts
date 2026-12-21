import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { loadBacklogFiles } from "./backlog.js";
import { buildItem, writeTaskFile } from "./build.js";
import { catchUpOne, discoverCrew, recordObservation } from "./catch-up.js";
import { formatCatIso, type Clock, type Sleeper } from "./clock.js";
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
import { planDispatch } from "./overlap.js";
import { pickItem } from "./pick.js";
import { runPatrol } from "./patrol.js";
import { runReportSummary, writeReportFiles, type ReportAgentRunner } from "./report.js";
import { createRedactor, type Redactor } from "./redact.js";
import { readShipmentGate, shipItem, type ShipResult } from "./ship.js";
import type { SonarService } from "./sonar.js";
import { acquirePidfile } from "./state.js";
import { runNightWorkflow, type NightTools } from "./workflow.js";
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
  stateDir: string;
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
  workflow: { threadId: string; runId: string; supersteps: number; checkpoints: number };
}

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
}

interface GateFailureOptions {
  reason: string;
  failedChecks: CheckResult[];
  nextStep: "sync" | "patrol";
  checkBlocked: boolean;
  heartbeatReason: boolean;
}

function freshCheckpoint(night: string, step: Checkpoint["step"], startedAt: string, item?: Item): Checkpoint {
  return {
    night,
    step,
    startedAt,
    sequence: 0,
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
  clockOut: Date
): Promise<CrewRuntime> {
  return {
    deps,
    config: deps.config,
    paths: deps.paths,
    clock: deps.clock,
    night,
    runDir,
    clockOut,
    log: new NightLog(join(runDir, "events.jsonl"), deps.redactor, deps.clock),
    backlog: await resolveBacklog(deps, deps.paths),
    sessionIdFactory: deps.newSessionId ?? randomUUID,
    patrolIntervalMs: deps.config.patrolIntervalMinutes * 60_000
  };
}

async function refreshSonarGates(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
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
  return { ...current, step: "summary" };
}

async function logReportSummary(runtime: CrewRuntime, active: Checkpoint): Promise<Checkpoint> {
  const events = await runtime.log.read();
  const saved = events.find((event) => event.step === "report" &&
    (event.outcome === "agent" || event.outcome === "template"));
  if (saved) {
    return {
      ...active, step: "report", reportLogged: true,
      reportSummary: typeof saved.summary === "string" ? saved.summary : "",
      reportSource: saved.outcome === "agent" ? "agent" : "template",
      reportCostUsd: typeof saved.costUsd === "number" ? saved.costUsd : 0
    };
  }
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
  return {
    ...active,
    step: "report",
    reportLogged: true,
    reportSummary: summary.summary ?? "",
    reportSource: summary.source,
    reportCostUsd: summary.costUsd
  };
}

async function writeReportForCheckpoint(
  runtime: CrewRuntime,
  active: Checkpoint
): Promise<Checkpoint> {
  const events = await runtime.log.read();
  if (events.some((event) => event.step === "report" && event.outcome === "written")) {
    return { ...active, step: "done" };
  }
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
  return { ...active, step: "done" };
}

async function syncStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  if (runtime.clock.now() >= runtime.clockOut) return { ...current, step: "sonar" };
  const { available, changed, merged, inFlight, jobs, observed } = await discoverCrew(runtime);
  const deferred = new Set((await runtime.log.read())
    .filter((event) => event.outcome === "deferred").map((event) => event.branch));
  if (current.patrolRanAt && !changed && !runtime.config.sharedInfrastructure.length) {
    return { ...current, step: "patrol" };
  }
  const siblings = { available, merged, inFlight, observed, jobs: jobs.filter((job) => !deferred.has(job.pull.headRefName)) };
  return { ...current, siblings, step: siblings.jobs.length ? "catch-up" : "pick" };
}

function nextSibling(current: Checkpoint): Checkpoint {
  const siblings = current.siblings!;
  const jobs = siblings.jobs.slice(1);
  return { ...current, siblings: { ...siblings, jobs }, step: jobs.length ? "catch-up" : "pick" };
}

async function catchUpStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  await catchUpOne(runtime, current.siblings!.jobs[0]);
  return nextSibling(current);
}

async function pickStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const { config, log, paths, backlog, night } = runtime;
  const siblings = current.siblings!;
  // Publish the observation only after Omega has committed each branch outcome.
  await recordObservation(runtime, siblings.observed);
  if (runtime.clock.now() >= runtime.clockOut) return freshCheckpoint(night, "sonar", current.startedAt);
  if (config.sharedInfrastructure.length && !siblings.available) {
    // Discovery failed. Do not dispatch a standalone change without knowing what is open.
    return freshCheckpoint(night, "patrol", current.startedAt);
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
    return freshCheckpoint(night, "patrol", current.startedAt);
  }
  const ledger = await loadLedger(paths.runsDir);
  const deferred = events.flatMap((event) =>
    event.outcome === "deferred" && event.item ? [event.item] : []);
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
    return freshCheckpoint(night, "patrol", current.startedAt);
  }
  const item = result.picked;
  // Check scope against live day builds. Shipped branches are stacked, not parallel builds.
  const active = live.map((row) => row.item).filter((id) =>
    !ledger.shipped[id] && !deferred.includes(id) && !siblings.inFlight.includes(id));
  if (active.length) {
    const batches = planDispatch([...active, item.id], backlog, config);
    if (batches.some((entry) => entry.batch > 1)) {
      await log.append({ step: "pick", item: item.id, outcome: "overlap", batches });
      return freshCheckpoint(night, "patrol", current.startedAt);
    }
  }
  await log.append({
    step: "pick",
    item: item.id,
    outcome: "picked",
    title: item.title,
    skipped: result.skipped
  });
  return freshCheckpoint(night, "plan", current.startedAt, item);
}

async function planStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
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
  return {
    ...freshCheckpoint(night, "prepare", current.startedAt, item),
    task: planned.task,
    planSource: planned.source,
    branch,
    worktreePath
  };
}

async function prepareStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const { item, branch } = current;
  if (!item || !branch || !current.task) throw new Error("checkpoint step prepare is incomplete");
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
  const migration = await reserveMigration(runtime.deps, item.id);
  const taskFile = join(runtime.runDir, "tasks", item.id + "-task.md");
  const sessionId = runtime.sessionIdFactory();
  await writeTaskFile(taskFile, current.task + "\n\n" + migrationRule(migration));
  await runtime.log.append({ step: "build", item: item.id, outcome: "session_recorded", sessionId });
  return {
    ...current, step: "build", worktreePath: wt.path, migration, sessionId, taskFile,
    task: undefined, resultFile: join(runtime.runDir, "results", item.id + "-attempt-1.json")
  };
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
): Promise<Checkpoint> {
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
  return freshCheckpoint(runtime.night, "sync", current.startedAt);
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

async function buildStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const { item, worktreePath, sessionId, taskFile, resultFile } = current;
  if (!item || !worktreePath || !sessionId || !taskFile || !resultFile) {
    throw new Error("checkpoint step build is incomplete");
  }
  const resume = current.retryCount > 0;
  const promptFile = current.retryPromptFile ?? taskFile;
  const startedAt = runtime.clock.now();
  const beforeWorktrees = await listRegisteredWorktrees({
    runner: runtime.deps.runner,
    repoPath: worktreePath,
    timeoutMs: runtime.config.timeouts.commandSeconds * 1000
  });
  const rawBuild = await buildItem({
    runner: runtime.deps.tirionRunner,
    worktreePath,
    sessionId,
    resume,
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
  const enforced = await enforceBuildChanges(runtime, worktreePath, rawBuild, beforeWorktrees);
  await logBuildEvent(
    runtime,
    item,
    enforced.build,
    sessionId,
    resume,
    enforced.failureReason
  );
  if (enforced.failureReason !== null) {
    return recordBuildFailure(runtime, current, item, enforced.failureReason);
  }
  return { ...current, step: "verify", buildResult: enforced.build };
}

async function verifyStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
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
  return { ...current, step: "gate", verify };
}

async function recordGateFailure(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  options: GateFailureOptions
): Promise<Checkpoint> {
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
  return freshCheckpoint(runtime.night, options.nextStep, current.startedAt);
}

async function scheduleGateRetry(
  runtime: CrewRuntime,
  current: Checkpoint,
  item: Item,
  decision: GateDecision
): Promise<Checkpoint> {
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
  return {
    ...current,
    step: "build",
    retryCount: retryAttempt,
    retryPromptFile,
    resultFile: join(runtime.runDir, "results", `${item.id}-attempt-${retryAttempt + 1}.json`),
    buildResult: undefined,
    verify: undefined
  };
}

async function gateStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const item = current.item;
  const verify = current.verify;
  if (!item || !verify) throw new Error("checkpoint step gate is incomplete");
  const decision = decideGate({ verify, retryCount: current.retryCount });
  if (decision.action === "ship") {
    await runtime.log.append({ step: "gate", item: item.id, outcome: "passed", reason: decision.reason });
    return { ...current, step: "ship" };
  }
  if (decision.action === "retry") {
    const retrySpend = eventsSpendUsd(await runtime.log.read());
    if (retrySpend >= runtime.config.budgets.nightlyUsd) {
      return recordGateFailure(runtime, current, item, {
        reason: "spend cap reached",
        failedChecks: decision.failedChecks,
        nextStep: "patrol",
        checkBlocked: false,
        heartbeatReason: true
      });
    }
    return scheduleGateRetry(runtime, current, item, decision);
  }
  return recordGateFailure(runtime, current, item, {
    reason: decision.reason,
    failedChecks: decision.failedChecks,
    nextStep: "sync",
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

async function pollStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const { prNumber, worktreePath, item, pollStarted, fixRound = 0 } = current;
  if (!prNumber || !worktreePath || !item || pollStarted === undefined) throw new Error("Incomplete poll state");
  const state = await waitForPrGate({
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
  const gate = { ciStatus: state.ciStatus, sonarGate: state.sonarGate, timedOut: state.timedOut };
  if (current.pendingFix) await runtime.log.append({ ...current.pendingFix, ...gate });
  if (gateIsRed(state) && fixRound < MAX_POST_SHIP_FIX_ROUNDS &&
      eventsSpendUsd(await runtime.log.read()) < runtime.config.budgets.nightlyUsd) {
    return { ...current, step: "fix", gateState: state, pendingFix: undefined };
  }
  await runtime.log.append({
    step: "ship", item: item.id, outcome: "final_gate", prNumber, ...gate,
    failedChecks: checksForLog(state), rounds: fixRound,
    durationMs: Math.max(0, runtime.clock.now().getTime() - pollStarted)
  });
  return freshCheckpoint(runtime.night, "sync", current.startedAt);
}

async function fixStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const { item, prNumber, worktreePath, branch, sessionId, gateState: before } = current;
  if (!item || !prNumber || !worktreePath || !branch || !before) throw new Error("Incomplete fix state");
  const round = (current.fixRound ?? 0) + 1;
  const started = runtime.clock.now();
  const build = await runFixRound(runtime.deps, {
    runDir: runtime.runDir, worktreePath, sessionId,
    name: item.id + "-fix-" + round,
    prompt: buildPostShipFixPrompt({ item, prNumber, round, ...before })
  });
  const push: FixPushResult = build.status === "succeeded"
    ? await commitAndPushFix(runtime, worktreePath, branch, item.id, prNumber, round)
    : { result: "build_failed", error: buildFailureReason(build) ?? "fix build failed" };
  const pendingFix: NightLogEntry = {
    step: "ship", item: item.id, outcome: "fix_round", round, prNumber,
    trigger: fixTrigger(before), result: push.result, pushed: push.result === "pushed",
    buildStatus: build.status, buildExitClassification: build.exitClassification, costKnown: build.costKnown,
    durationMs: Math.max(0, runtime.clock.now().getTime() - started.getTime()),
    failedChecks: checksForLog(before), failingConditions: before.failingConditions,
    sonarIssueKeys: before.sonarIssues.map((issue) => issue.key)
  };
  if (build.costKnown) pendingFix.costUsd = build.costUsd;
  if (push.error !== undefined) pendingFix.reason = push.error;
  return { ...current, step: "poll", fixRound: round, pendingFix, gateState: undefined };
}

async function shipStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  if (!validShipCheckpoint(current)) throw new Error("checkpoint step ship is incomplete");
  const { item, verify, buildResult, sessionId, worktreePath, branch } = current;
  const shipStarted = runtime.clock.now();
  const itemEvents = await runtime.log.read();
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
    redactor: runtime.deps.redactor
  });
  const durationMs = Math.max(0, runtime.clock.now().getTime() - shipStarted.getTime());
  if (!ship.shipped) {
    await logShipFailed(runtime, item, ship, durationMs);
    return freshCheckpoint(runtime.night, "sync", current.startedAt);
  }
  return {
    ...current, step: "receipt", buildResult: undefined,
    shipment: { ship, durationMs, itemCostUsd, itemCostKnown }
  };
}

async function receiptStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const { ship, durationMs, itemCostUsd, itemCostKnown } = current.shipment!;
  const receipt = await readShipmentGate(ship, runtime.deps.sonar);
  await logShipShipped(runtime, current, current.item!, receipt, durationMs, itemCostUsd, itemCostKnown);
  if (ship.prNumber === null) return freshCheckpoint(runtime.night, "sync", current.startedAt);
  return {
    ...current, step: "poll", prNumber: ship.prNumber, pollStarted: runtime.clock.now().getTime(),
    shipment: undefined, verify: undefined
  };
}

async function patrolStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  if (runtime.clock.now() >= runtime.clockOut) return { ...current, step: "sonar" };
  const previous = (await runtime.log.read()).find((event) =>
    event.sequence === current.sequence && event.step === "patrol" && event.outcome === "heartbeat");
  if (previous) return { ...current, step: "rest", patrolRanAt: previous.ts };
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
  return { ...current, step: "rest", patrolRanAt: formatCatIso(runtime.clock.now()) };
}

async function restStep(runtime: CrewRuntime, current: Checkpoint): Promise<Checkpoint> {
  const wake = Math.min(runtime.clockOut.getTime(), Date.parse(current.patrolRanAt!) + runtime.patrolIntervalMs);
  const remaining = wake - runtime.clock.now().getTime();
  if (remaining > 0) await runtime.deps.sleeper.sleep(remaining);
  return { ...current, step: "sync" };
}

async function deferStep(runtime: CrewRuntime, current: Checkpoint, refused: boolean): Promise<Checkpoint> {
  const { step, item, siblings, prNumber } = current;
  const job = step === "catch-up" ? siblings!.jobs[0] : undefined;
  const label = step === "poll" || step === "fix" ? "Post-ship checks" : step;
  if (current.pendingFix) await runtime.log.append(current.pendingFix);
  await runtime.log.append({
    journalReplayBlocked: refused,
    step, item: job?.itemId ?? item?.id ?? null, outcome: "deferred",
    branch: job?.pull.headRefName ?? current.branch, prNumber: job?.pull.number ?? prNumber,
    reason: refused
      ? label + " interrupted. Omega refused to repeat an uncertain operation. Review before retrying."
      : label + " interrupted or failed. Review the journal and any external effects before retrying."
  });
  if (job) return nextSibling(current);
  if (step === "sonar") return { ...current, step: "summary" };
  if (step === "summary") return { ...current, step: "report" };
  if (step === "report") return { ...current, step: "done", reportFailed: true };
  if (step === "sync" || step === "pick") return freshCheckpoint(runtime.night, "patrol", current.startedAt);
  if (step === "patrol") return { ...current, step: "rest", patrolRanAt: formatCatIso(runtime.clock.now()) };
  // Keep reservations on uncertain mutations. A later item must not reuse a possibly published number.
  return freshCheckpoint(runtime.night, "sync", current.startedAt);
}

function nightTools(runtime: CrewRuntime): NightTools {
  const scoped = (state: Checkpoint) => ({ ...runtime, log: runtime.log.forStep(state.sequence) });
  const bind = (action: (runtime: CrewRuntime, state: Checkpoint) => Promise<Checkpoint>) =>
    (state: Checkpoint) => action(scoped(state), state);
  return {
    sync: bind(syncStep), "catch-up": bind(catchUpStep), pick: bind(pickStep),
    plan: bind(planStep), prepare: bind(prepareStep), build: bind(buildStep),
    verify: bind(verifyStep), gate: bind(gateStep), ship: bind(shipStep),
    receipt: bind(receiptStep), poll: bind(pollStep), fix: bind(fixStep), patrol: bind(patrolStep), rest: bind(restStep),
    sonar: bind(refreshSonarGates), summary: bind(logReportSummary), report: bind(writeReportForCheckpoint),
    defer: (state, refused) => deferStep(scoped(state), state, refused)
  };
}

/** Runs one night: pick/plan/build/verify/gate/ship cycles, patrol until clock-out, then report. */
export async function runCrewNight(deps: CrewDependencies, options: RunCrewOptions = {}): Promise<RunCrewResult> {
  const { paths, clock } = deps;
  const startedNow = clock.now();
  const pidHandle = await acquirePidfile({
    pidFile: paths.pidFile,
    pid: deps.pid ?? process.pid,
    isAlive: deps.isAlive
  });
  try {
    return await runNightWorkflow(deps, startedNow, options, async (night, clockOut) =>
      nightTools(await createCrewRuntime(deps, night, join(paths.runsDir, night), clockOut)));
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
    stateDir: join(options.repoRoot, "state"),
    pidFile: join(options.repoRoot, "state", "crew.pid")
  };
}

export function createCrewRedactor(env: Record<string, string | undefined>): Redactor {
  return createRedactor({
    knownSecrets: [env.DEEPSEEK_API_KEY, env.COMMANDCODE_API_KEY, env.SONARQUBE_TOKEN, env.SONAR_TOKEN, env.GH_TOKEN, env.GITHUB_TOKEN]
  });
}
