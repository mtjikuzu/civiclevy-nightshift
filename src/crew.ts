import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { loadBacklogFiles } from "./backlog.js";
import { buildItem, writeTaskFile } from "./build.js";
import { computeClockOut, formatNightDate, type Clock, type Sleeper } from "./clock.js";
import type { CommandRunner } from "./command.js";
import { decideGate } from "./gate.js";
import { buildLedgerFromNights, eventsSpendUsd, itemSpendUsd, readAllEvents } from "./ledger.js";
import { NightLog } from "./night-log.js";
import type { AgentProviderFactory } from "./omega-agent.js";
import { planItem, type PlanDependencies } from "./plan.js";
import { pickItem } from "./pick.js";
import { runPatrol } from "./patrol.js";
import { runReportSummary, writeReportFiles, type ReportAgentRunner } from "./report.js";
import { createRedactor, type Redactor } from "./redact.js";
import { shipItem } from "./ship.js";
import type { SonarService } from "./sonar.js";
import { acquirePidfile, readCheckpoint, writeCheckpoint } from "./state.js";
import { buildRetryPrompt } from "./task-template.js";
import type { BacklogItem as Item, BacklogItem, Checkpoint, CrewConfig, Ledger } from "./types.js";
import { verifyWorktree } from "./verify.js";
import { createFreshWorktree } from "./worktree.js";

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
  planAgentRunner?: PlanDependencies["agentRunner"];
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
  return events.filter(
    (event) =>
      event.item === itemId &&
      (event.step === "gate" || event.step === "ship") &&
      event.outcome === "failed"
  ).length;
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
  const log = new NightLog(join(runDir, "events.jsonl"), deps.redactor, clock);
  const pidHandle = await acquirePidfile({
    pidFile: paths.pidFile,
    pid: deps.pid ?? process.pid,
    isAlive: deps.isAlive
  });

  try {
    let cp = await readCheckpoint(paths.stateFile);
    if (!cp || cp.night !== night) {
      cp = freshCheckpoint(night, "pick", startedNow.toISOString());
      await writeCheckpoint(paths.stateFile, cp);
    }

    const save: SaveFn = async (next: Checkpoint): Promise<Checkpoint> => {
      const updated: Checkpoint = { ...next, updatedAt: clock.now().toISOString() };
      cp = updated;
      await writeCheckpoint(paths.stateFile, updated);
      return updated;
    };

    const backlog =
      deps.loadBacklogImpl !== undefined
        ? await deps.loadBacklogImpl()
        : await loadBacklogFiles({
            productRepo: paths.productRepo,
            fallbackDir: join(paths.repoRoot, ".ref", "product")
          });
    const sessionIdFactory = deps.newSessionId ?? (() => randomUUID());
    const patrolIntervalMs = config.patrolIntervalMinutes * 60_000;

    const runReportStep = async (current: Checkpoint): Promise<Checkpoint> => {
      let active = current;
      if (!active.reportLogged) {
        // Refresh the SonarQube gate for PRs shipped during the night before writing the report.
        const preEvents = await log.read();
        for (const event of preEvents) {
          if (
            event.step === "ship" &&
            event.outcome === "shipped" &&
            typeof event.item === "string" &&
            typeof event.prNumber === "number"
          ) {
            const gate = await deps.sonar.qualityGate(event.prNumber).catch(() => null);
            if (typeof gate === "string") {
              await log.append({
                step: "ship",
                item: event.item,
                outcome: "sonar_gate",
                prNumber: event.prNumber,
                sonarGate: gate
              });
            }
          }
        }
        const events = await log.read();
        const reportStarted = clock.now();
        const summary = await runReportSummary({
          events,
          night,
          config,
          env: deps.env,
          providerFactory: deps.providerFactory,
          agentRunner: deps.reportAgentRunner
        });
        const durationMs = Math.max(0, clock.now().getTime() - reportStarted.getTime());
        await log.append({
          step: "report",
          item: null,
          outcome: summary.source,
          costUsd: summary.costUsd,
          durationMs,
          ...(summary.note !== undefined ? { note: summary.note } : {})
        });
        active = await save({
          ...active,
          step: "report",
          reportLogged: true,
          reportSummary: summary.summary ?? "",
          reportSource: summary.source,
          reportCostUsd: summary.costUsd
        });
      }
      const events = await log.read();
      const written = await writeReportFiles({
        reportDir: runDir,
        night,
        events,
        summary: active.reportSummary && active.reportSummary !== "" ? active.reportSummary : null
      });
      await log.append({
        step: "report",
        item: null,
        outcome: "written",
        reportMd: written.mdPath,
        reportHtml: written.htmlPath,
        shipped: written.data.shipped.length,
        totalCostUsd: written.data.totalCostUsd
      });
      return save({ ...active, step: "done" });
    };

    while (true) {
      const current = cp;

      if (current.step === "done") {
        const events = await log.read();
        await writeReportFiles({
          reportDir: runDir,
          night,
          events,
          summary: current.reportSummary && current.reportSummary !== "" ? current.reportSummary : null
        });
        return { exitCode: 0, night, checkpoint: current };
      }

      if (current.step === "report") {
        const done = await runReportStep(current);
        return { exitCode: 0, night, checkpoint: done };
      }

      if (
        (current.step === "pick" || current.step === "patrol") &&
        clock.now().getTime() >= clockOut.getTime()
      ) {
        const reportCp = await save({ ...freshCheckpoint(night, "report", current.startedAt), reportLogged: false });
        const done = await runReportStep(reportCp);
        return { exitCode: 0, night, checkpoint: done };
      }

      switch (current.step) {
        case "pick": {
          const spend = eventsSpendUsd(await log.read());
          if (spend >= config.budgets.nightlyUsd) {
            await log.append({
              step: "pick",
              item: null,
              outcome: "spend_cap",
              spendUsd: spend,
              capUsd: config.budgets.nightlyUsd
            });
            await save(freshCheckpoint(night, "patrol", current.startedAt));
            continue;
          }
          const ledger = await loadLedger(paths.runsDir);
          const result = pickItem({
            items: backlog,
            completed: config.completedItems,
            ledger,
            maxFailures: config.maxItemFailures
          });
          for (const blocked of result.newlyBlocked) {
            await log.append({
              step: "pick",
              item: blocked.id,
              outcome: "blocked",
              reason: blocked.reason
            });
          }
          if (result.picked === null) {
            await log.append({
              step: "pick",
              item: null,
              outcome: "none",
              skipped: result.skipped
            });
            await log.heartbeat(null, {
              phase: "pick",
              spendUsd: spend,
              capUsd: config.budgets.nightlyUsd
            });
            await save(freshCheckpoint(night, "patrol", current.startedAt));
            continue;
          }
          const item = result.picked;
          await log.append({
            step: "pick",
            item: item.id,
            outcome: "picked",
            title: item.title,
            skipped: result.skipped
          });
          await save({
            ...freshCheckpoint(night, "plan", current.startedAt, item),
            item
          });
          continue;
        }

        case "plan": {
          const item = current.item;
          if (!item) throw new Error("checkpoint step plan has no item");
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
          await log.append({
            step: "plan",
            item: item.id,
            outcome: planned.source,
            costUsd: planned.costUsd,
            durationMs,
            ...(planned.note !== undefined ? { note: planned.note } : {})
          });
          await save({
            ...freshCheckpoint(night, "build", current.startedAt, item),
            item,
            task: planned.task,
            planSource: planned.source,
            planCostUsd: planned.costUsd,
            branch,
            worktreePath
          });
          continue;
        }

        case "build": {
          const item = current.item;
          if (!item) throw new Error("checkpoint step build has no item");
          const branch = current.branch ?? `night/${item.id.toLowerCase()}`;
          let active = current;
          let worktreePath = active.worktreePath ?? join(paths.worktreeRoot, item.id.toLowerCase());

          if (active.worktreeCreated !== true) {
            const ledger = await loadLedger(paths.runsDir);
            const ledgerBranches = ledger.shippedOrder.map((id) => `night/${id.toLowerCase()}`);
            const wtStarted = clock.now();
            const wt = await createFreshWorktree({
              runner: deps.runner,
              repoPath: paths.productRepo,
              worktreeRoot: paths.worktreeRoot,
              itemId: item.id,
              branch,
              ledgerBranches,
              timeoutMs: config.timeouts.commandSeconds * 1000
            });
            worktreePath = wt.path;
            await log.append({
              step: "build",
              item: item.id,
              outcome: "worktree_created",
              worktreePath: wt.path,
              branch: wt.branch,
              mergedBranches: wt.mergedBranches,
              durationMs: Math.max(0, clock.now().getTime() - wtStarted.getTime())
            });
            active = await save({
              ...active,
              step: "build",
              branch,
              worktreePath,
              worktreeCreated: true
            });
          }

          const taskFile = active.taskFile ?? join(runDir, "tasks", `${item.id}-task.md`);
          const resultFile =
            active.resultFile ?? join(runDir, "results", `${item.id}-attempt-${active.retryCount + 1}.json`);
          const taskContent = active.task ?? "";
          const alreadyLaunched = active.buildLaunched === true;
          let sessionId = active.sessionId;

          if (!alreadyLaunched) {
            sessionId = sessionIdFactory();
            await writeTaskFile(taskFile, taskContent);
            active = await save({
              ...active,
              step: "build",
              taskFile,
              resultFile,
              sessionId,
              buildLaunched: true,
              buildStartedAt: clock.now().toISOString()
            });
            await log.append({
              step: "build",
              item: item.id,
              outcome: "session_recorded",
              sessionId
            });
          } else {
            if (sessionId === undefined) {
              throw new Error("checkpoint has buildLaunched without a session id");
            }
            active = await save({
              ...active,
              step: "build",
              taskFile,
              resultFile,
              buildStartedAt: clock.now().toISOString()
            });
          }

          const promptFile = alreadyLaunched && active.retryPromptFile ? active.retryPromptFile : taskFile;
          const startedAt = new Date(active.buildStartedAt ?? clock.now().toISOString());
          const build = await buildItem({
            runner: deps.tirionRunner,
            worktreePath,
            sessionId,
            resume: alreadyLaunched,
            timeoutSeconds: config.timeouts.tirionSeconds,
            maxModelRequests: config.tirionMaxModelRequests,
            resultFile,
            taskFile,
            promptFile,
            env: deps.env,
            clock,
            startedAt
          });
          await log.append({
            step: "build",
            item: item.id,
            outcome: build.requestCapReached ? "request_cap" : build.status,
            maxModelRequests: build.maxModelRequests,
            ...(build.requestCapReached ? { count: build.maxModelRequests } : {}),
            ...(build.costKnown ? { costUsd: build.costUsd } : {}),
            costKnown: build.costKnown,
            durationMs: build.durationMs,
            sessionId,
            resumed: alreadyLaunched,
            exitClassification: build.exitClassification,
            toolCalls: build.toolCalls,
            ...(build.excerpt !== "" ? { excerpt: build.excerpt } : {})
          });
          await save({ ...active, step: "verify", buildResult: build });
          continue;
        }

        case "verify": {
          const item = current.item;
          if (!item || !current.worktreePath) throw new Error("checkpoint step verify is incomplete");
          const verify = await verifyWorktree({
            runner: deps.runner,
            worktreePath: current.worktreePath,
            commandTimeoutMs: config.timeouts.commandSeconds * 1000,
            item,
            clock
          });
          await log.append({
            step: "verify",
            item: item.id,
            outcome: verify.passed ? "passed" : "failed",
            durationMs: verify.durationMs,
            testCount: verify.testCount,
            checks: verify.checks
          });
          await save({ ...current, step: "gate", verify });
          continue;
        }

        case "gate": {
          const item = current.item;
          const verify = current.verify;
          if (!item || !verify) throw new Error("checkpoint step gate is incomplete");
          if (current.buildResult?.requestCapReached) {
            // Stopped at the model-request cap: a failed attempt, never a same-session retry.
            const reason = `stopped at the ${current.buildResult.maxModelRequests}-request limit`;
            await log.append({ step: "gate", item: item.id, outcome: "failed", reason, failedChecks: [] });
            const events = await log.read();
            if (failureCount(events, item.id) >= config.maxItemFailures) {
              await log.append({ step: "pick", item: item.id, outcome: "blocked", reason });
            }
            await log.heartbeat(item.id, {
              phase: "cycle_end",
              outcome: "failed",
              reason,
              spendUsd: eventsSpendUsd(events),
              capUsd: config.budgets.nightlyUsd
            });
            await save(freshCheckpoint(night, "pick", current.startedAt));
            continue;
          }
          const decision = decideGate({ verify, retryCount: current.retryCount });
          if (decision.action === "ship") {
            await log.append({ step: "gate", item: item.id, outcome: "passed", reason: decision.reason });
            await save({ ...current, step: "ship" });
            continue;
          }
          if (decision.action === "retry") {
            const retryEvents = await log.read();
            const retrySpend = eventsSpendUsd(retryEvents);
            if (retrySpend >= config.budgets.nightlyUsd) {
              // Spend cap reached before the retry: record the failure and go straight to patrol.
              await log.append({
                step: "gate",
                item: item.id,
                outcome: "failed",
                reason: "spend cap reached",
                failedChecks: decision.failedChecks
              });
              await log.heartbeat(item.id, {
                phase: "cycle_end",
                outcome: "failed",
                reason: "spend cap reached",
                spendUsd: retrySpend,
                capUsd: config.budgets.nightlyUsd
              });
              await save(freshCheckpoint(night, "patrol", current.startedAt));
              continue;
            }
            const retryAttempt = current.retryCount + 1;
            const retryPrompt = buildRetryPrompt(item, decision.failedChecks);
            const retryPromptFile = join(runDir, "tasks", `${item.id}-retry-${retryAttempt}.md`);
            await writeTaskFile(retryPromptFile, retryPrompt);
            await log.append({
              step: "gate",
              item: item.id,
              outcome: "retry",
              reason: decision.reason,
              failedChecks: decision.failedChecks
            });
            await save({
              ...current,
              step: "build",
              retryCount: retryAttempt,
              retryPromptFile,
              resultFile: join(runDir, "results", `${item.id}-attempt-${retryAttempt + 1}.json`),
              buildResult: undefined,
              verify: undefined,
              buildStartedAt: undefined
            });
            continue;
          }
          // Still failing after the one retry: leave the branch unpushed and record the failure.
          await log.append({
            step: "gate",
            item: item.id,
            outcome: "failed",
            reason: decision.reason,
            failedChecks: decision.failedChecks
          });
          const events = await log.read();
          if (failureCount(events, item.id) >= config.maxItemFailures) {
            await log.append({ step: "pick", item: item.id, outcome: "blocked", reason: decision.reason });
          }
          await log.heartbeat(item.id, {
            phase: "cycle_end",
            outcome: "failed",
            spendUsd: eventsSpendUsd(events),
            capUsd: config.budgets.nightlyUsd
          });
          await save(freshCheckpoint(night, "pick", current.startedAt));
          continue;
        }

        case "ship": {
          const item = current.item;
          if (
            !item ||
            !current.verify ||
            !current.buildResult ||
            !current.sessionId ||
            !current.worktreePath ||
            !current.branch
          ) {
            throw new Error("checkpoint step ship is incomplete");
          }
          const shipStarted = clock.now();
          const itemEvents = await log.read();
          const itemCostUsd = itemSpendUsd(itemEvents, item.id);
          const itemCostKnown = !itemEvents.some(
            (event) => event.item === item.id && event.costKnown === false
          );
          const ship = await shipItem({
            runner: deps.runner,
            item,
            worktreePath: current.worktreePath,
            branch: current.branch,
            timeoutMs: config.timeouts.commandSeconds * 1000,
            verify: current.verify,
            buildResult: current.buildResult,
            itemCostUsd,
            itemCostKnown,
            sessionId: current.sessionId,
            planSource: current.planSource ?? "template",
            sonar: deps.sonar,
            redactor: deps.redactor
          });
          const durationMs = Math.max(0, clock.now().getTime() - shipStarted.getTime());
          if (ship.shipped) {
            await log.append({
              step: "ship",
              item: item.id,
              outcome: "shipped",
              prUrl: ship.prUrl,
              prNumber: ship.prNumber,
              branch: current.branch,
              existing: ship.existing,
              sonarGate: ship.sonarGate,
              testCount: current.verify.testCount,
              itemCostUsd,
              itemCostKnown,
              durationMs
            });
            await log.heartbeat(item.id, {
              phase: "cycle_end",
              outcome: "shipped",
              spendUsd: eventsSpendUsd(await log.read()),
              capUsd: config.budgets.nightlyUsd
            });
          } else {
            await log.append({
              step: "ship",
              item: item.id,
              outcome: "failed",
              reason: ship.reason ?? "ship failed",
              durationMs
            });
            const events = await log.read();
            if (failureCount(events, item.id) >= config.maxItemFailures) {
              await log.append({
                step: "pick",
                item: item.id,
                outcome: "blocked",
                reason: ship.reason ?? "ship failed"
              });
            }
            await log.heartbeat(item.id, {
              phase: "cycle_end",
              outcome: "failed",
              spendUsd: eventsSpendUsd(events),
              capUsd: config.budgets.nightlyUsd
            });
          }
          await save(freshCheckpoint(night, "pick", current.startedAt));
          continue;
        }

        case "patrol": {
          const patrol = await runPatrol({
            runner: deps.runner,
            sonar: deps.sonar,
            repoPath: paths.productRepo,
            worktreeRoot: paths.worktreeRoot,
            timeoutMs: config.timeouts.commandSeconds * 1000,
            clock
          });
          const events = await log.read();
          await log.append({
            step: "patrol",
            item: null,
            outcome: "heartbeat",
            testOutcome: patrol.testOutcome,
            testExcerpt: patrol.testExcerpt,
            sonarIssues: patrol.sonarIssueCount,
            sonarAvailable: patrol.sonarAvailable,
            sonarIssuesDetail: patrol.sonarIssues,
            ...(patrol.sonarError !== undefined ? { sonarError: patrol.sonarError } : {}),
            durationMs: patrol.durationMs,
            spendUsd: eventsSpendUsd(events),
            capUsd: config.budgets.nightlyUsd
          });
          await save({
            ...current,
            step: "patrol",
            patrolRanAt: clock.now().toISOString()
          });
          const remainingMs = clockOut.getTime() - clock.now().getTime();
          if (remainingMs > 0) {
            await deps.sleeper.sleep(Math.min(patrolIntervalMs, remainingMs));
          }
          continue;
        }

        default:
          throw new Error(`Unknown checkpoint step: ${String((current as Checkpoint).step)}`);
      }
    }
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
    knownSecrets: [env.DEEPSEEK_API_KEY, env.SONAR_TOKEN, env.GH_TOKEN, env.GITHUB_TOKEN]
  });
}
