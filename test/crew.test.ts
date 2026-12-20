import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandRequest, CommandResult, CommandRunner } from "../src/command.js";
import { formatNightDate } from "../src/clock.js";
import { createCrewPaths, createCrewRedactor, runCrewNight, type CrewDependencies } from "../src/crew.js";
import { runDayCommand } from "../src/day.js";
import { reservations } from "../src/migration.js";
import type { PlanDependencies } from "../src/plan.js";
import type { ReportAgentRunner } from "../src/report.js";
import type { SonarService } from "../src/sonar.js";
import { PidLockError, readCheckpoint, writeCheckpoint } from "../src/state.js";
import type { BacklogItem, Checkpoint, CrewConfig, NightEvent } from "../src/types.js";
import { FakeClock, FakeSleeper, fail, ok, runnerFrom, withTempDir, type RecordingRunner } from "./helpers.js";

const TEST_OUTPUT = [
  "--- PASS: TestA (0.00s)",
  "--- PASS: TestB (0.01s)",
  "ok  example.com/app/internal/old\t0.2s\tcoverage: 91.0% of statements",
  "ok  example.com/app/internal/new\t0.2s\tcoverage: 95.0% of statements"
].join("\n");

const r6dItem: BacklogItem = {
  id: "R6d",
  title: "Amend the same profile",
  source: "build-pack",
  estimateMinutes: 35,
  dependencies: ["R6c"],
  description: "Use the application workflow for allowed profile changes.",
  cases: ["Given an approved address, when a new address is proposed, then the old address stays effective."],
  order: 0
};

const r7aItem: BacklogItem = {
  id: "R7a",
  title: "Record the tax rate",
  source: "build-pack",
  estimateMinutes: 20,
  dependencies: [],
  description: "Record a tax rate for a levy.",
  cases: ["Given a levy, when a tax rate is recorded, then the levy uses it."],
  order: 1
};

const r10cItem: BacklogItem = {
  id: "R10c",
  title: "Convert without duplication",
  source: "build-pack",
  estimateMinutes: 30,
  dependencies: ["R6d"],
  description: "Convert a verified pass into a permanent party.",
  cases: ["Given a verified pass, when it is converted, then one party exists."],
  order: 2
};

interface HarnessOptions {
  items?: BacklogItem[];
  configOverrides?: Partial<CrewConfig>;
  envOverrides?: Record<string, string | undefined>;
  existingPr?: boolean;
  gofmtFail?: boolean;
  gofmtFailCount?: number;
  shipCreateFail?: boolean;
  tirionImpl?: (request: CommandRequest, resultFile: string) => Promise<CommandResult> | CommandResult;
  planAgentRunner?: PlanDependencies["agentRunner"];
  reportAgentRunner?: ReportAgentRunner;
  clockStart?: string;
  untilMinutes?: number;
  state?: Checkpoint;
  writeEvents?: string;
  isAlive?: (pid: number) => boolean;
  extraRunner?: (request: CommandRequest) => CommandResult | undefined;
}

interface Harness {
  deps: CrewDependencies;
  clock: FakeClock;
  sleeper: FakeSleeper;
  start: Date;
  night: string;
  runDir: string;
  tirionRequests: CommandRequest[];
  runner: RecordingRunner;
  tirionRunner: RecordingRunner;
  worktreeRoot: string;
}

async function createHarness(dir: string, options: HarnessOptions = {}): Promise<Harness> {
  const start = new Date(options.clockStart ?? "2025-05-01T22:00:00.000Z");
  const clock = new FakeClock(start);
  const sleeper = new FakeSleeper(clock);
  const night = formatNightDate(start);
  const until = new Date(start.getTime() + (options.untilMinutes ?? 10) * 60_000).toISOString();
  const worktreeRoot = options.configOverrides?.worktreeRoot ?? join(dir, "worktrees");
  const config: CrewConfig = {
    productRepo: "/product/repo",
    worktreeRoot,
    sharedInfrastructure: [],
    hotPaths: [],
    itemPaths: {},
    completedItems: ["R6c"],
    models: { plan: "deepseek-v4-flash", report: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com" },
    budgets: { nightlyUsd: 6, planRunUsd: 0.25, reportRunUsd: 0.25 },
    timeouts: { tirionSeconds: 60, commandSeconds: 30 },
    patrolIntervalMinutes: 10,
    defaultHours: 1,
    maxItemFailures: 2,
    tirionMaxModelRequests: 250,
    ...options.configOverrides
  };
  const paths = createCrewPaths({
    repoRoot: dir,
    productRepo: config.productRepo,
    worktreeRoot: config.worktreeRoot
  });
  const runDir = join(paths.runsDir, night);

  const env: Record<string, string | undefined> = {
    DEEPSEEK_API_KEY: "sk-testsky1234567890",
    CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres?host=/var/run/postgresql",
    PATH: "/bin",
    HOME: "/home/night",
    NIGHT_UNTIL: until,
    UNLISTED_SECRET: "should-not-reach-tirion",
    ...options.envOverrides
  };

  const tirionRequests: CommandRequest[] = [];
  const tirionRunner = runnerFrom(async (request: CommandRequest): Promise<CommandResult> => {
    tirionRequests.push(request);
    const resultFileIndex = request.args?.indexOf("--result-file") ?? -1;
    const resultFile = resultFileIndex >= 0 ? (request.args?.[resultFileIndex + 1] ?? "") : "";
    if (options.tirionImpl) return options.tirionImpl(request, resultFile);
    if (resultFile !== "") {
      await mkdir(dirname(resultFile), { recursive: true });
      await writeFile(
        resultFile,
        JSON.stringify({
          usage: { turn: { estimated_usd_micros: 1_000_000 } },
          outcome: { status: "completed" },
          exit_classification: "success",
          tools: { calls: [{ name: "bash" }] },
          final_text: "All tests pass."
        }),
        "utf8"
      );
    }
    clock.advance(2000);
    return ok();
  });

  let gofmtFailuresRemaining = options.gofmtFailCount ?? 0;
  const runner = runnerFrom((request: CommandRequest): CommandResult => {
    const extra = options.extraRunner?.(request);
    if (extra !== undefined) return extra;
    const args = request.args ?? [];
    if (request.command === "gofmt") {
      if (options.gofmtFail) return ok("main.go\n");
      if (gofmtFailuresRemaining > 0) {
        gofmtFailuresRemaining -= 1;
        return ok("main.go\n");
      }
      return ok("");
    }
    if (request.command === "golangci-lint") return ok("0 issues.\n");
    if (request.command === "go") {
      if (args[0] === "vet") return ok("");
      if (args[0] === "test") return ok(TEST_OUTPUT);
      return fail("unexpected go command");
    }
    if (request.command === "git") {
      if (args.includes("fetch")) return ok();
      if (args.includes("--no-merged")) return ok("");
      if (args.includes("worktree") && args.includes("list")) {
        return ok("worktree /product/repo\nHEAD abc\nworktree /product/repo/r6d\n");
      }
      if (args.includes("remove") || args.includes("branch")) return fail("not found");
      if (args.includes("add") || args.includes("merge") || args.includes("commit") || args.includes("push")) {
        return ok();
      }
      if (args.includes("ls-tree")) {
        return args.includes("internal/store/migrations")
          ? ok("internal/store/migrations/00001_init.sql\n")
          : ok("internal/old/main.go\n");
      }
      if (args.includes("diff")) {
        return args.includes("--raw")
          ? ok(":100644 100644 0000000 0000000 M\tmain.go\n")
          : ok("");
      }
      if (args.includes("ls-files")) return ok("");
      if (args.includes("status")) return ok(" M main.go\n");
      return fail(`unexpected git ${args.join(" ")}`);
    }
    if (request.command === "gh") {
      if (args[1] === "list") {
        return ok(
          options.existingPr
            ? '[{"number":7,"url":"https://github.com/mtjikuzu/civiclevy/pull/7"}]'
            : "[]"
        );
      }
      if (args[1] === "create") {
        return options.shipCreateFail
          ? fail("create failed")
          : ok("https://github.com/mtjikuzu/civiclevy/pull/77\n");
      }
      if (args[1] === "view") {
        return ok(
          JSON.stringify({
            statusCheckRollup: [
              { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS", title: "", detailsUrl: "" }
            ]
          })
        );
      }
      if (args[1] === "checks") {
        return ok(
          JSON.stringify([{ name: "ci", state: "SUCCESS", bucket: "pass", description: "", link: "" }])
        );
      }
    }
    return fail(`unexpected ${request.command} ${args.join(" ")}`);
  });

  if (options.state) {
    await writeCheckpoint(paths.stateFile, options.state);
  }
  if (options.writeEvents) {
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "events.jsonl"), options.writeEvents, "utf8");
  }

  let sessionCounter = 0;
  const deps: CrewDependencies = {
    config,
    paths,
    clock,
    sleeper,
    runner,
    tirionRunner,
    sonar: {
      async qualityGate() {
        return "OK";
      },
      async openIssues() {
        return { available: true, count: 1, issues: [] };
      }
    },
    redactor: createCrewRedactor(env),
    env,
    planAgentRunner: options.planAgentRunner ?? (async () => ({ content: "MODEL TASK FOR R6d", costUsd: 0.1 })),
    reportAgentRunner: options.reportAgentRunner ?? (async () => ({ content: "Quiet night, nothing failed.", costUsd: 0.05 })),
    loadBacklogImpl: async () => options.items ?? [r6dItem],
    newSessionId: () => `sess-${(sessionCounter += 1)}`,
    pid: 4242,
    isAlive: options.isAlive ?? (() => false)
  };

  return { deps, clock, sleeper, start, night, runDir, tirionRequests, runner, tirionRunner, worktreeRoot };
}

async function readEvents(runDir: string): Promise<NightEvent[]> {
  const raw = await readFile(join(runDir, "events.jsonl"), "utf8");
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as NightEvent);
}

function checkpointBase(night: string, start: Date, step: Checkpoint["step"]): Checkpoint {
  const iso = start.toISOString();
  return {
    night,
    step,
    startedAt: iso,
    updatedAt: iso,
    retryCount: 0,
    item: r6dItem
  };
}

function buildResult() {
  return {
    status: "succeeded" as const,
    exitCode: 0,
    costUsd: 1,
    costKnown: true,
    outcomeStatus: "completed",
    exitClassification: "success",
    toolCalls: [],
    finalText: "All tests pass.",
    excerpt: "",
    durationMs: 2000,
    requestCapReached: false,
    maxModelRequests: 250
  };
}

function verifyPassed() {
  return {
    passed: true,
    checks: [{ name: "gofmt", passed: true, excerpt: "" }],
    testCount: 7,
    durationMs: 100
  };
}

describe("crew integration", () => {
  it("runs a full happy night, ships one PR, patrols and writes the report from the log", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir);
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(result.checkpoint.step).toBe("done");

      const events = await readEvents(h.runDir);
      for (const event of events) {
        expect(event.ts).toBeTypeOf("string");
        expect(event.ts.endsWith("+02:00")).toBe(true);
        expect(event.ts.endsWith("Z")).toBe(false);
        expect(event.step).toBeTypeOf("string");
        expect("item" in event).toBe(true);
        expect(event.outcome).toBeTypeOf("string");
      }
      const steps = events.map((event) => `${event.step}:${event.outcome}`);
      expect(steps).toContain("plan:agent");
      expect(steps).toContain("build:session_recorded");
      expect(steps).toContain("build:succeeded");
      expect(steps).toContain("verify:passed");
      expect(steps).toContain("gate:passed");
      expect(steps).toContain("ship:shipped");
      expect(steps).toContain("ship:sonar_gate");
      expect(steps).toContain("pick:none");
      expect(steps).toContain("patrol:heartbeat");
      expect(steps).toContain("report:agent");
      expect(steps).toContain("report:written");
      expect(steps).toContain("heartbeat:ok");
      // session id is recorded before launch
      expect(events.findIndex((event) => event.outcome === "session_recorded")).toBeLessThan(
        events.findIndex((event) => event.step === "build" && event.outcome === "succeeded")
      );

      const shipEvent = events.find((event) => event.step === "ship" && event.outcome === "shipped");
      expect(shipEvent).toMatchObject({
        item: "R6d",
        prUrl: "https://github.com/mtjikuzu/civiclevy/pull/77",
        prNumber: 77,
        branch: "night/r6d",
        existing: false,
        sonarGate: "OK",
        testCount: 2,
        itemCostUsd: 1.1
      });

      const tirion = h.tirionRequests[0];
      expect(tirion?.command).toBe("tirion");
      expect(tirion?.args).toContain("--session-id");
      expect(tirion?.args).toContain("sess-1");
      expect(tirion?.args).toContain("--max-model-requests");
      expect(tirion?.args?.[(tirion.args?.indexOf("--max-model-requests") ?? 0) + 1]).toBe("250");
      expect(tirion?.cwd).toBe(join(h.worktreeRoot, "r6d"));
      expect(tirion?.env).toEqual({
        PATH: "/bin",
        HOME: "/home/night",
        DEEPSEEK_API_KEY: "sk-testsky1234567890",
        CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres?host=/var/run/postgresql"
      });
      expect(tirion?.env).not.toHaveProperty("UNLISTED_SECRET");

      const taskFile = join(h.runDir, "tasks", "R6d-task.md");
      expect(await readFile(taskFile, "utf8")).toMatch(/MODEL TASK FOR R6d[\s\S]*use exactly 00002/);

      // Report numbers match the saved log (plan 0.1 + build 1 + report 0.05 = 1.15).
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      const html = await readFile(join(h.runDir, "report.html"), "utf8");
      expect(markdown).toContain("Total: $1.1500");
      expect(markdown).toContain("| R6d | $1.1000 |");
      expect(markdown).toContain("| R6d | 2 |");
      expect(markdown).toContain("https://github.com/mtjikuzu/civiclevy/pull/77");
      expect(markdown).toContain("tests: 2");
      expect(markdown).toContain("Quiet night, nothing failed.");
      expect(html).toContain("Total: $1.1500");
      expect(html).toContain("Quiet night, nothing failed.");
      expect(markdown).toContain("+02:00");
      expect(markdown).not.toContain("2025-05-01T22:00:00.000Z");

      const cp = await readCheckpoint(h.deps.paths.stateFile);
      expect(cp).toMatchObject({
        step: "done",
        reportLogged: true,
        reportSource: "agent",
        reportSummary: "Quiet night, nothing failed.",
        reportCostUsd: 0.05
      });
      expect(events.filter((event) => event.costUsd !== undefined).reduce((sum, event) => sum + Number(event.costUsd), 0)).toBeCloseTo(1.15);
      expect(h.sleeper.sleeps).toEqual([10 * 60_000 - 2000]);
      await expect(readFile(h.deps.paths.pidFile, "utf8")).rejects.toThrow();
    });
  });

  it("retries once in the same session, then fails and blocks after two failed attempts", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, { gofmtFail: true });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(4);
      expect(await reservations(h.deps)).toEqual([]);
      expect(await readFile(join(h.runDir, "tasks", "R6d-retry-1.md"), "utf8")).toContain("use exactly 00002");
      const first = h.tirionRequests[0];
      const retry = h.tirionRequests[1];
      const secondAttempt = h.tirionRequests[2];
      expect(first?.args).toContain("--session-id");
      expect(first?.args).toContain("sess-1");
      expect(retry?.args).toContain("--resume");
      expect(retry?.args).toContain("--resume-existing");
      expect(retry?.args).toContain("sess-1");
      expect(secondAttempt?.args).toContain("sess-2");
      expect(retry?.args?.[(retry.args?.indexOf("--prompt") ?? 0) + 1]).toContain("R6d-retry-1.md");

      const retryPrompt = await readFile(join(h.runDir, "tasks", "R6d-retry-1.md"), "utf8");
      expect(retryPrompt).toContain("gofmt");
      expect(retryPrompt).toContain("main.go");

      const events = await readEvents(h.runDir);
      expect(events.filter((event) => event.step === "gate" && event.outcome === "retry")).toHaveLength(2);
      expect(events.filter((event) => event.step === "gate" && event.outcome === "failed")).toHaveLength(2);
      expect(events.filter((event) => event.outcome === "blocked")).toHaveLength(1);
      expect(events.some((event) => event.step === "ship")).toBe(false);
      expect(events.some((event) => event.step === "verify" && event.outcome === "failed")).toBe(true);

      // nothing was pushed
      expect(h.runner.requests.some((request) => (request.args ?? []).includes("push"))).toBe(false);
      const forgeCalls = h.runner.requests.filter((request) => request.command === "gh");
      expect(forgeCalls.every((request) => request.args?.includes("all") && request.args.includes("list"))).toBe(true);

      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("## Items rolled back");
      expect(markdown).toContain("R6d: failed after retry: gofmt");
      expect(markdown).toContain("Item R6d is blocked");
      expect((await readCheckpoint(h.deps.paths.stateFile))?.step).toBe("done");
    });
  });

  it("records the session id before launch so a restart resumes the same Tirion session", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        tirionImpl: () => {
          throw new Error("simulated kill");
        }
      });
      await expect(runCrewNight(h.deps)).rejects.toThrow("simulated kill");
      const afterCrash = await readCheckpoint(h.deps.paths.stateFile);
      expect(afterCrash).toMatchObject({
        step: "build",
        sessionId: "sess-1",
        buildLaunched: true,
        worktreeCreated: true
      });
      const eventsAfterCrash = await readEvents(h.runDir);
      expect(eventsAfterCrash.some((event) => event.outcome === "session_recorded")).toBe(true);
      expect(eventsAfterCrash.some((event) => event.step === "build" && event.outcome === "succeeded")).toBe(false);
      // pidfile released after the failure
      await expect(readFile(h.deps.paths.pidFile, "utf8")).rejects.toThrow();

      // Restart with a working Tirion runner and the same state.
      const resumedRequests: CommandRequest[] = [];
      const resumedTirion = runnerFrom(async (request: CommandRequest) => {
        resumedRequests.push(request);
        expect(request.args).toContain("--resume");
        expect(request.args).toContain("--resume-existing");
        expect(request.args).toContain("sess-1");
        const resultFile = request.args?.[(request.args.indexOf("--result-file") ?? 0) + 1] ?? "";
        await mkdir(dirname(resultFile), { recursive: true });
        await writeFile(
          resultFile,
          JSON.stringify({
            usage: { turn: { estimated_usd_micros: 1_000_000 } },
            outcome: { status: "completed" },
            exit_classification: "success",
            tools: { calls: 1 },
            final_text: "Finished after resume."
          }),
          "utf8"
        );
        return ok();
      });
      const restarted = await runCrewNight({ ...h.deps, tirionRunner: resumedTirion });
      expect(resumedRequests).toHaveLength(1);
      expect(restarted.exitCode).toBe(0);
      expect(restarted.checkpoint.step).toBe("done");
      const events = await readEvents(h.runDir);
      expect(events.filter((event) => event.outcome === "session_recorded")).toHaveLength(1);
      expect(events.filter((event) => event.step === "plan")).toHaveLength(1);
      expect(events.filter((event) => event.step === "ship" && event.outcome === "shipped")).toHaveLength(1);
      expect(events.find((event) => event.step === "build" && event.outcome === "succeeded")).toMatchObject({
        sessionId: "sess-1",
        resumed: true
      });
      expect(h.tirionRequests).toHaveLength(1);
    });
  });

  it("resumes at each recorded step from the checkpoint", async () => {
    const steps: Checkpoint["step"][] = ["plan", "build", "verify", "gate", "ship", "report", "done"];
    for (const step of steps) {
      await withTempDir(async (dir) => {
        const probeStart = new Date("2025-05-01T22:00:00.000Z");
        const night = formatNightDate(probeStart);
        const worktreePath = join(dir, "worktrees", "r6d");
        const base = checkpointBase(night, probeStart, step);
        let state: Checkpoint = { ...base };
        if (step !== "plan") {
          state = {
            ...state,
            task: "TASK",
            planSource: "template",
            planCostUsd: 0,
            branch: "night/r6d",
            worktreePath,
            worktreeCreated: true,
            sessionId: "sess-x",
            buildLaunched: true,
            buildStartedAt: probeStart.toISOString(),
            taskFile: join(dir, "runs", night, "tasks", "R6d-task.md"),
            resultFile: join(dir, "runs", night, "results", "R6d-attempt-1.json")
          };
        }
        if (["verify", "gate", "ship"].includes(step)) {
          state = { ...state, buildResult: buildResult() };
        }
        if (["gate", "ship"].includes(step)) {
          state = { ...state, verify: verifyPassed() };
        }
        if (step === "report") {
          state = { ...state, reportLogged: true, reportSummary: "Saved summary." };
        }
        if (step === "done") {
          state = { ...state, reportSummary: "Already done." };
        }
        const h = await createHarness(dir, {
          state,
          existingPr: step === "ship"
        });
        const result = await runCrewNight(h.deps);
        expect(result.exitCode).toBe(0);
        expect(result.checkpoint.step).toBe("done");
        const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
        if (step === "report") expect(markdown).toContain("Saved summary.");
        if (step === "done") expect(markdown).toContain("Already done.");
        if (step === "plan") {
          expect(h.tirionRequests[0]?.args).toContain("--session-id");
        }
        if (step === "build") {
          expect(h.tirionRequests[0]?.args).toContain("--resume");
          expect(
            h.runner.requests.some(
              (request) =>
                request.command === "git" &&
                (request.args ?? []).includes("worktree") &&
                (request.args ?? []).includes("add") &&
                (request.args ?? []).some((arg) => arg.includes("r6d"))
            )
          ).toBe(false);
        }
        if (step === "verify" || step === "gate" || step === "ship") {
          expect(h.tirionRequests).toHaveLength(0);
        }
        if (step === "gate") {
          expect(h.runner.requests.some((request) => request.command === "gofmt")).toBe(false);
        }
        if (step === "ship") {
          expect(h.runner.requests.some((request) => request.command === "gh" && request.args?.[1] === "create")).toBe(false);
          const events = await readEvents(h.runDir);
          expect(events.find((event) => event.step === "ship")).toMatchObject({ outcome: "shipped", existing: true });
        }
        if (step === "done") {
          expect(h.runner.requests).toHaveLength(0);
          expect(h.tirionRequests).toHaveLength(0);
        }
      });
    }
  });

  it("switches to patrol when the nightly spend cap is reached", async () => {
    await withTempDir(async (dir) => {
      const start = new Date("2025-05-01T22:00:00.000Z");
      const night = formatNightDate(start);
      const h = await createHarness(dir, {
        writeEvents: `${JSON.stringify({ ts: start.toISOString(), step: "build", item: "R6d", outcome: "succeeded", costUsd: 6.5 })}\n`
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(0);
      const events = await readEvents(h.runDir);
      const cap = events.find((event) => event.step === "pick" && event.outcome === "spend_cap");
      expect(cap).toMatchObject({ item: null, spendUsd: 6.5, capUsd: 6 });
      expect(events.some((event) => event.step === "patrol" && event.outcome === "heartbeat")).toBe(true);
      expect(events.some((event) => event.step === "plan")).toBe(false);
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("| R6d | $6.5000 |");
      expect(markdown).toContain("Total: $6.5500");
      expect((await readCheckpoint(h.deps.paths.stateFile))?.step).toBe("done");
      expect(night).toBe(formatNightDate(start));
    });
  });

  it("patrols when nothing is pickable and ends with a report at clock-out", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        items: [r6dItem],
        configOverrides: { completedItems: ["R6c", "R6d"] }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(0);
      const events = await readEvents(h.runDir);
      expect(events.find((event) => event.step === "pick")).toMatchObject({ outcome: "none" });
      expect(events.some((event) => event.step === "heartbeat" && event.phase === "pick")).toBe(true);
      expect(events.filter((event) => event.step === "patrol")).toHaveLength(1);
      expect(events.some((event) => event.step === "report" && event.outcome === "written")).toBe(true);
      expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain("## Patrol findings");
    });
  });

  it.each([false, true])("resumes a logged report without double billing (written=%s)", async (written) => {
    await withTempDir(async (dir) => {
      const start = new Date("2025-05-01T22:00:00.000Z");
      const state = checkpointBase(formatNightDate(start), start, "report");
      const summary = "Quiet night.";
      const events: NightEvent[] = [
        { ts: start.toISOString(), step: "report", item: null, outcome: "agent", summary, costUsd: 0.05 }
      ];
      if (written) events.push({ ts: start.toISOString(), step: "report", item: null, outcome: "written" });
      const h = await createHarness(dir, {
        state: written ? { ...state, reportLogged: true, reportSummary: summary } : state,
        writeEvents: events.map((event) => JSON.stringify(event) + "\n").join("")
      });
      const { checkpoint } = await runCrewNight(h.deps);
      expect(checkpoint.reportSummary).toBe(summary);
      if (!written) expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain(summary);
      expect((await readEvents(h.runDir)).map((event) => event.outcome)).toEqual(["agent", "written"]);
    });
  });

  it("writes a report immediately at clock-out with the deterministic summary fallback", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        envOverrides: { DEEPSEEK_API_KEY: undefined }
      });
      const result = await runCrewNight(h.deps, { hours: 0 });
      expect(result.exitCode).toBe(0);
      expect(result.checkpoint.step).toBe("done");
      expect(h.tirionRequests).toHaveLength(0);
      const events = await readEvents(h.runDir);
      expect(events.find((event) => event.step === "report")).toMatchObject({
        outcome: "template",
        costUsd: 0
      });
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("Deterministic report generated from the saved night log");
      expect(events.some((event) => event.step === "pick")).toBe(false);
    });
  });

  it("redacts known secrets from the night log", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        envOverrides: { DEEPSEEK_API_KEY: "plainsecretvalue99" },
        planAgentRunner: async () => {
          throw new Error("provider echoed plainsecretvalue99 back");
        }
      });
      await runCrewNight(h.deps);
      const raw = await readFile(join(h.runDir, "events.jsonl"), "utf8");
      expect(raw).toContain("[REDACTED]");
      expect(raw).not.toContain("plainsecretvalue99");
      const events = await readEvents(h.runDir);
      expect(events.find((event) => event.step === "plan")).toMatchObject({ outcome: "template" });
    });
  });

  it("defers an unavailable branch lookup without creating a pull or exhausting retries", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        extraRunner: ({ command, args }) =>
          command === "gh" && args?.includes("--head") && args[1] === "list" ? fail("offline") : undefined
      });
      await runCrewNight(h.deps);
      expect(h.runner.requests.some(({ args }) => args?.[1] === "create")).toBe(false);
      const events = await readEvents(h.runDir);
      expect(events.filter((event) => event.step === "ship")).toMatchObject([
        { outcome: "deferred", reason: "gh pr list failed: offline" }
      ]);
      expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain("gh pr list failed: offline");
    });
  });

  it("does not replay a fix after a crash between pushing and recording its result", async () => {
    await withTempDir(async (dir) => {
      let views = 0;
      const h = await createHarness(dir, {
        extraRunner: ({ command, args }) => {
          if (command !== "gh" || args?.[1] !== "view") return undefined;
          if (++views === 2) throw new Error("crash after push");
          return ok(JSON.stringify({ statusCheckRollup: [
            { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "FAILURE" }
          ] }));
        }
      });
      await expect(runCrewNight(h.deps)).rejects.toThrow("crash after push");
      await runCrewNight(h.deps);
      expect(h.tirionRequests).toHaveLength(2);
      expect(h.runner.requests.filter(({ args }) => args?.includes("push"))).toHaveLength(2);
      const events = await readEvents(h.runDir);
      expect(events.filter((event) => event.outcome === "shipped" && event.step === "ship")).toHaveLength(1);
      expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain("Post-ship checks interrupted");
    });
  });

  it("counts repeated shipping failures toward blocking and keeps going", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, { shipCreateFail: true });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      expect(await reservations(h.deps)).toEqual([]);
      expect(events.filter((event) => event.step === "ship" && event.outcome === "failed")).toHaveLength(2);
      expect(events.filter((event) => event.outcome === "blocked")).toHaveLength(1);
      expect(events.some((event) => event.step === "ship" && event.outcome === "shipped")).toBe(false);
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("gh pr create failed");
    });
  });

  it("refuses a second concurrent crew via the pidfile", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, { isAlive: (pid) => pid === 999 });
      await mkdir(dirname(h.deps.paths.pidFile), { recursive: true });
      await writeFile(h.deps.paths.pidFile, "999\n", "utf8");
      await expect(runCrewNight(h.deps)).rejects.toThrow(PidLockError);
    });
  });

  it("ignores a checkpoint from another night and starts fresh", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        state: {
          night: "1999-01-01",
          step: "done",
          startedAt: "1999-01-01T00:00:00.000Z",
          updatedAt: "1999-01-01T00:00:00.000Z",
          retryCount: 0
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(result.night).toBe(h.night);
      expect((await readCheckpoint(h.deps.paths.stateFile))?.night).toBe(h.night);
      expect(h.tirionRequests).toHaveLength(1);
    });
  });

  it("rejects incomplete checkpoints", async () => {
    const cases: { step: Checkpoint["step"]; patch?: Partial<Checkpoint>; needle: string }[] = [
      { step: "plan", needle: "plan has no item" },
      { step: "build", needle: "build has no item" },
      { step: "verify", needle: "verify is incomplete" },
      { step: "gate", needle: "gate is incomplete" },
      { step: "ship", needle: "ship is incomplete" }
    ];
    for (const scenario of cases) {
      await withTempDir(async (dir) => {
        const start = new Date("2025-05-01T22:00:00.000Z");
        const state: Checkpoint = {
          night: formatNightDate(start),
          step: scenario.step,
          startedAt: start.toISOString(),
          updatedAt: start.toISOString(),
          retryCount: 0
        };
        const h = await createHarness(dir, { state });
        await expect(runCrewNight(h.deps)).rejects.toThrow(scenario.needle);
        await expect(readFile(h.deps.paths.pidFile, "utf8")).rejects.toThrow();
      });
    }
  });

  it("keeps per-item cost from the plan and every build attempt across a gate retry", async () => {
    await withTempDir(async (dir) => {
      let attempt = 0;
      const h = await createHarness(dir, {
        gofmtFailCount: 1,
        reportAgentRunner: async () => ({ content: "Quiet night, nothing failed.", costUsd: 0 }),
        tirionImpl: async (_request, resultFile) => {
          attempt += 1;
          await mkdir(dirname(resultFile), { recursive: true });
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: attempt === 1 ? 1_000_000 : 2_000_000 } },
              outcome: { status: "completed" },
              exit_classification: "success",
              tools: { calls: 1 },
              final_text: "done"
            }),
            "utf8"
          );
          return ok();
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildCosts = events
        .filter((event) => event.step === "build" && typeof event.costUsd === "number")
        .map((event) => event.costUsd);
      expect(buildCosts).toEqual([1, 2]);
      const ship = events.find((event) => event.step === "ship" && event.outcome === "shipped");
      expect(ship).toMatchObject({ itemCostUsd: 3.1, itemCostKnown: true });
      const create = h.runner.requests.find(
        (request) => request.command === "gh" && request.args?.[1] === "create"
      );
      expect(create?.args?.join(" ")).toContain("Cost: $3.1000");
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("| R6d | $3.1000 |");
      expect(markdown).toContain("Total: $3.1000");
    });
  });

  it("includes build cost in the nightly budget check once the result file is read", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        items: [r6dItem, r7aItem],
        configOverrides: {
          budgets: { nightlyUsd: 1.5, planRunUsd: 0.25, reportRunUsd: 0.25 }
        },
        reportAgentRunner: async () => ({ content: "Quiet night, nothing failed.", costUsd: 0 }),
        tirionImpl: async (_request, resultFile) => {
          // No mkdir here: buildItem must create the results directory itself.
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: 2_000_000 } },
              outcome: { status: "completed" },
              exit_classification: "success",
              tools: { calls: 1 },
              final_text: "Done."
            }),
            "utf8"
          );
          return ok();
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "succeeded");
      expect(buildEvent).toMatchObject({ item: "R6d", costKnown: true, costUsd: 2 });
      expect(events.some((event) => event.item === "R7a" && event.step === "plan")).toBe(false);
      expect(events.find((event) => event.step === "pick" && event.outcome === "spend_cap")).toMatchObject({
        spendUsd: 2.1,
        capUsd: 1.5
      });
      expect(h.tirionRequests).toHaveLength(1);
    });
  });

  it("runs a post-ship fix round when CI checks and the Sonar gate are red, then records the green gate", async () => {
    await withTempDir(async (dir) => {
      let fixed = false;
      let checkCalls = 0;
      const fixRoundCost = 500_000;
      const h = await createHarness(dir, {
        reportAgentRunner: async () => ({ content: "Quiet night, nothing failed.", costUsd: 0 }),
        extraRunner: (request) => {
          const args = request.args ?? [];
          if (request.command === "gh" && args[0] === "pr" && args[1] === "view") {
            checkCalls += 1;
            return checkCalls === 1
              ? ok(
                  JSON.stringify({
                    statusCheckRollup: [
                      {
                        __typename: "CheckRun",
                        name: "ci",
                        status: "COMPLETED",
                        conclusion: "FAILURE",
                        title: "tests failed",
                        detailsUrl: "https://ci/1"
                      }
                    ]
                  })
                )
              : ok(
                  JSON.stringify({
                    statusCheckRollup: [
                      {
                        __typename: "CheckRun",
                        name: "ci",
                        status: "COMPLETED",
                        conclusion: "SUCCESS",
                        title: "",
                        detailsUrl: ""
                      }
                    ]
                  })
                );
          }
          return undefined;
        },
        tirionImpl: async (request, resultFile) => {
          const args = request.args ?? [];
          const promptIndex = args.indexOf("--prompt");
          const prompt = promptIndex >= 0 ? (args[promptIndex + 1] ?? "") : "";
          const isFix = prompt.includes("-fix-");
          if (isFix) fixed = true;
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: isFix ? fixRoundCost : 1_000_000 } },
              outcome: { status: "completed" },
              exit_classification: "success",
              tools: { calls: 1 },
              final_text: "Done."
            }),
            "utf8"
          );
          return ok();
        }
      });
      h.deps.sonar = {
        async qualityGate() {
          return fixed ? "OK" : "ERROR";
        },
        async openIssues() {
          return { available: true, count: 0, issues: [] };
        },
        async qualityGateDetails() {
          return {
            status: "ERROR",
            conditions: [
              {
                metricKey: "new_coverage",
                status: "ERROR",
                actualValue: "70",
                comparator: "LT",
                errorThreshold: "80"
              }
            ]
          };
        },
        async pullRequestIssues() {
          return {
            available: true,
            count: 1,
            issues: [{ key: "sonar-1", message: "Reduce duplication", severity: "MAJOR" }]
          };
        }
      } satisfies SonarService;

      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(2);
      const fixRequest = h.tirionRequests[1];
      expect(fixRequest?.args).toContain("--resume");
      expect(fixRequest?.args).toContain("--resume-existing");
      expect(fixRequest?.args).toContain("sess-1");
      expect(fixRequest?.args?.[(fixRequest.args?.indexOf("--prompt") ?? 0) + 1]).toContain("R6d-fix-1.md");

      const fixPrompt = await readFile(join(h.runDir, "tasks", "R6d-fix-1.md"), "utf8");
      expect(fixPrompt).toContain("ci: FAILURE — tests failed — https://ci/1");
      expect(fixPrompt).toContain("new_coverage: ERROR (actual 70 LT threshold 80)");
      expect(fixPrompt).toContain("- [MAJOR] Reduce duplication (sonar-1)");
      expect(fixPrompt).toContain("Never change the quality gate, SonarQube settings or project configuration");

      const pushes = h.runner.requests.filter(
        (request) => request.command === "git" && (request.args ?? []).includes("push")
      );
      expect(pushes).toHaveLength(2);
      const fixCommit = h.runner.requests.find(
        (request) =>
          request.command === "git" &&
          (request.args ?? []).includes("commit") &&
          (request.args ?? []).some((arg) => arg.includes("round 1"))
      );
      expect(fixCommit?.args).toContain("Fix PR #77 checks and Sonar findings for R6d (round 1)");

      const events = await readEvents(h.runDir);
      const fixEvent = events.find((event) => event.step === "ship" && event.outcome === "fix_round");
      expect(fixEvent).toMatchObject({
        item: "R6d",
        round: 1,
        prNumber: 77,
        trigger: "ci_and_sonar",
        result: "pushed",
        pushed: true,
        buildStatus: "succeeded",
        costKnown: true,
        costUsd: 0.5,
        ciStatus: "green",
        sonarGate: "OK",
        timedOut: false
      });
      const finalGate = events.find((event) => event.step === "ship" && event.outcome === "final_gate");
      expect(finalGate).toMatchObject({
        item: "R6d",
        prNumber: 77,
        ciStatus: "green",
        sonarGate: "OK",
        rounds: 1,
        timedOut: false
      });

      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("## Post-ship checks");
      expect(markdown).toContain(
        "- R6d fix round 1: ci_and_sonar -> pushed — cost: $0.5000 — failing checks: ci: FAILURE (tests failed)"
      );
      expect(markdown).toContain("- R6d final gate: CI green; SonarQube OK; fix rounds 1");
      expect(markdown).toContain("| R6d | $1.6000 |");
      expect(markdown).toContain("Total: $1.6000");
      expect(markdown).toContain("SonarQube: OK");
      const html = await readFile(join(h.runDir, "report.html"), "utf8");
      expect(html).toContain("<h2>Post-ship checks</h2>");
      expect(html).toContain("R6d final gate: CI green; SonarQube OK; fix rounds 1");
    });
  });

  it("runs at most two post-ship fix rounds and reports a PR that stays red", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        reportAgentRunner: async () => ({ content: "Quiet night, nothing failed.", costUsd: 0 }),
        extraRunner: (request) => {
          const args = request.args ?? [];
          if (request.command === "gh" && args[0] === "pr" && args[1] === "view") {
            return ok(
              JSON.stringify({
                statusCheckRollup: [
                  {
                    __typename: "CheckRun",
                    name: "ci",
                    status: "COMPLETED",
                    conclusion: "FAILURE",
                    title: "tests failed",
                    detailsUrl: ""
                  }
                ]
              })
            );
          }
          return undefined;
        },
        tirionImpl: async (request, resultFile) => {
          const args = request.args ?? [];
          const promptIndex = args.indexOf("--prompt");
          const isFix = promptIndex >= 0 && (args[promptIndex + 1] ?? "").includes("-fix-");
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: isFix ? 300_000 : 1_000_000 } },
              outcome: { status: "completed" },
              exit_classification: "success",
              tools: { calls: 1 },
              final_text: "Done."
            }),
            "utf8"
          );
          return ok();
        }
      });
      h.deps.sonar = {
        async qualityGate() {
          return "ERROR";
        },
        async openIssues() {
          return { available: true, count: 0, issues: [] };
        },
        async qualityGateDetails() {
          return {
            status: "ERROR",
            conditions: [
              {
                metricKey: "duplications",
                status: "ERROR",
                actualValue: "5",
                comparator: null,
                errorThreshold: "3"
              }
            ]
          };
        }
      };

      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(3);
      const events = await readEvents(h.runDir);
      const rounds = events.filter((event) => event.step === "ship" && event.outcome === "fix_round");
      expect(rounds).toHaveLength(2);
      expect(rounds.map((event) => event.round)).toEqual([1, 2]);
      expect(rounds[0]).toMatchObject({ trigger: "ci_and_sonar", result: "pushed", pushed: true });
      const finalGate = events.find((event) => event.step === "ship" && event.outcome === "final_gate");
      expect(finalGate).toMatchObject({
        ciStatus: "red",
        sonarGate: "ERROR",
        rounds: 2,
        timedOut: false
      });
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("- R6d fix round 2: ci_and_sonar -> pushed — cost: $0.3000");
      expect(markdown).toContain("- R6d final gate: CI red; SonarQube ERROR; fix rounds 2 — failing checks: ci: FAILURE (tests failed)");
      expect(markdown).toContain("CI checks for R6d are still red after 2 fix round(s): ci: FAILURE (tests failed)");
      expect(markdown).toContain("SonarQube gate for R6d is ERROR");
    });
  });

  it("fails a build with no Tirion result file and shows cost unavailable in the report", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        configOverrides: { maxItemFailures: 1 },
        reportAgentRunner: async () => ({ content: "Quiet night, nothing failed.", costUsd: 0 }),
        tirionImpl: () => ok()
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "failed");
      expect(buildEvent).toMatchObject({ item: "R6d", costKnown: false });
      expect(buildEvent?.costUsd).toBeUndefined();
      expect(String(buildEvent?.reason)).toContain("missing completed/success result");
      expect(events.some((event) => event.step === "ship" && event.outcome === "shipped")).toBe(false);
      expect(h.runner.requests.some((request) => request.command === "gh" && request.args?.[1] === "create")).toBe(
        false
      );
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("R6d: cost unavailable");
      expect(markdown).toContain("| R6d | cost unavailable |");
      expect(markdown).not.toContain("| R6d | $0.0000 |");
      expect(markdown).toContain("Cost unavailable for R6d");
      const html = await readFile(join(h.runDir, "report.html"), "utf8");
      expect(html).toContain("cost unavailable");
    });
  });

  it("does not retry when the nightly spend cap is already reached", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        gofmtFail: true,
        configOverrides: {
          budgets: { nightlyUsd: 0.5, planRunUsd: 0.25, reportRunUsd: 0.25 }
        },
        reportAgentRunner: async () => ({ content: "Quiet night, nothing failed.", costUsd: 0 })
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(1);
      const events = await readEvents(h.runDir);
      expect(events.some((event) => event.step === "gate" && event.outcome === "retry")).toBe(false);
      const failed = events.find((event) => event.step === "gate" && event.outcome === "failed");
      expect(failed).toMatchObject({ item: "R6d", reason: "spend cap reached" });
      expect(events.filter((event) => event.step === "build" && event.outcome === "succeeded")).toHaveLength(1);
      expect(events.some((event) => event.step === "patrol" && event.outcome === "heartbeat")).toBe(true);
      await expect(readFile(join(h.runDir, "tasks", "R6d-retry-1.md"), "utf8")).rejects.toThrow();
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("R6d: spend cap reached");
    });
  });

  it("records a request_cap stop, fails the attempt without retry, and reports the request limit", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        configOverrides: { maxItemFailures: 1 },
        tirionImpl: async (_request, resultFile) => {
          await mkdir(dirname(resultFile), { recursive: true });
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: 500_000 } },
              exit_classification: "incomplete",
              outcome: { status: "incomplete", reason: "step_limit" },
              tools: { calls: 250 },
              final_text: "stopped at the model-request limit (250 of 250 model requests)"
            }),
            "utf8"
          );
          return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(1);
      expect(h.tirionRequests[0]?.args).toContain("--max-model-requests");
      expect(
        h.tirionRequests[0]?.args?.[
          (h.tirionRequests[0]?.args?.indexOf("--max-model-requests") ?? 0) + 1
        ]
      ).toBe("250");

      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "request_cap");
      expect(buildEvent).toMatchObject({
        item: "R6d",
        maxModelRequests: 250,
        count: 250,
        reason: "stopped at the 250-request limit"
      });
      expect(events.some((event) => event.step === "verify")).toBe(false);
      expect(events.some((event) => event.step === "gate")).toBe(false);
      expect(events.some((event) => event.step === "ship")).toBe(false);
      expect(events.some((event) => event.step === "build" && event.outcome === "failed" && event.resumed === true)).toBe(false);
      expect(events.some((event) => event.outcome === "blocked")).toBe(true);

      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      const line = "R6d: stopped at the 250-request limit";
      expect(markdown).toContain(`- ${line}`);
      expect(markdown.indexOf(line)).toBeGreaterThan(markdown.indexOf("## What went wrong first"));
      expect(markdown.indexOf(line)).toBeLessThan(markdown.indexOf("## Items shipped"));
      const html = await readFile(join(h.runDir, "report.html"), "utf8");
      expect(html).toContain(`<li>${line}</li>`);
    });
  });

  it("stops an item whose build failed and moves on to the next item", async () => {
    await withTempDir(async (dir) => {
      let attempt = 0;
      const h = await createHarness(dir, {
        items: [r6dItem, r7aItem],
        configOverrides: { maxItemFailures: 1 },
        tirionImpl: async (_request, resultFile) => {
          attempt += 1;
          if (attempt === 1) {
            const warning = "warning: settings\n".repeat(80);
            return { exitCode: 1, stdout: "", stderr: `${warning}error: build exploded`, timedOut: false };
          }
          await mkdir(dirname(resultFile), { recursive: true });
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: 500_000 } },
              outcome: { status: "completed" },
              exit_classification: "success",
              tools: { calls: 1 },
              final_text: "Done."
            }),
            "utf8"
          );
          return ok();
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const failedBuild = events.find(
        (event) => event.step === "build" && event.item === "R6d" && event.outcome === "failed"
      );
      expect(failedBuild).toMatchObject({ reason: "error: build exploded" });
      expect(events.some((event) => event.item === "R6d" && event.step === "verify")).toBe(false);
      expect(events.some((event) => event.item === "R6d" && event.step === "gate")).toBe(false);
      expect(events.some((event) => event.item === "R6d" && event.outcome === "blocked")).toBe(true);
      expect(
        events.some((event) => event.item === "R7a" && event.step === "ship" && event.outcome === "shipped")
      ).toBe(true);
      expect(h.tirionRequests).toHaveLength(2);
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("R6d: error: build exploded");
    });
  });

  it("treats a timed out build as an item failure without verifying or gating", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        configOverrides: { maxItemFailures: 1 },
        tirionImpl: () => ({ exitCode: 1, stdout: "", stderr: "killed", timedOut: true })
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "timed_out");
      expect(buildEvent).toMatchObject({
        item: "R6d",
        costKnown: false,
        reason: "tirion timed out after 60s"
      });
      expect(events.some((event) => event.step === "verify")).toBe(false);
      expect(events.some((event) => event.step === "gate")).toBe(false);
      expect(events.some((event) => event.step === "ship")).toBe(false);
      expect(events.some((event) => event.outcome === "blocked")).toBe(true);
    });
  });

  it("treats a successful build with no worktree changes as failed and uses the final summary", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        configOverrides: { maxItemFailures: 1 },
        extraRunner: (request) => {
          const args = request.args ?? [];
          if (request.command === "git" && args.includes("--raw")) return ok("");
          if (request.command === "git" && args.includes("ls-files") && args.includes("--others")) return ok("");
          return undefined;
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "failed");
      expect(buildEvent).toMatchObject({ item: "R6d" });
      expect(String(buildEvent?.reason)).toContain("build produced no changes");
      expect(String(buildEvent?.reason)).toContain("All tests pass.");
      expect(events.some((event) => event.step === "verify")).toBe(false);
      expect(events.some((event) => event.step === "gate")).toBe(false);
      expect(events.some((event) => event.step === "ship")).toBe(false);
      expect(events.some((event) => event.outcome === "blocked")).toBe(true);
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("build produced no changes");
    });
  });

  it("fails a build that only adds a gitlink under .worktrees and opens no PR", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        configOverrides: { maxItemFailures: 1 },
        extraRunner: (request) => {
          const args = request.args ?? [];
          if (request.command === "git" && args.includes("--raw")) {
            return ok(":000000 160000 0000000 abc123 A\t.worktrees/r10b-enforce-expiry\n");
          }
          if (request.command === "git" && args.includes("ls-files") && args.includes("--others")) return ok("");
          return undefined;
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "failed");
      expect(String(buildEvent?.reason)).toContain("gitlink .worktrees/r10b-enforce-expiry");
      expect(events.some((event) => event.step === "verify")).toBe(false);
      expect(events.some((event) => event.step === "ship")).toBe(false);
      expect(h.runner.requests.some((request) => request.command === "gh" && request.args?.[1] === "create")).toBe(
        false
      );
      expect(h.runner.requests.some((request) => (request.args ?? []).includes("push"))).toBe(false);
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).toContain("gitlink .worktrees/r10b-enforce-expiry");
    });
  });

  it("fails a build that finishes with a non-completed outcome and records its summary", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        configOverrides: { maxItemFailures: 1 },
        tirionImpl: async (_request, resultFile) => {
          await mkdir(dirname(resultFile), { recursive: true });
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: 100_000 } },
              outcome: { status: "incomplete", reason: "blocked" },
              exit_classification: "success",
              tools: { calls: 2 },
              final_text: "Stopped: the spec conflicts with the repository."
            }),
            "utf8"
          );
          return ok();
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "failed");
      expect(String(buildEvent?.reason)).toContain("Stopped: the spec conflicts with the repository.");
      expect(events.some((event) => event.step === "verify")).toBe(false);
      expect(events.some((event) => event.step === "ship")).toBe(false);
    });
  });

  it("fails a build that leaves new git worktrees registered for the repository", async () => {
    await withTempDir(async (dir) => {
      let listCalls = 0;
      const h = await createHarness(dir, {
        configOverrides: { maxItemFailures: 1 },
        extraRunner: (request) => {
          const args = request.args ?? [];
          if (request.command === "git" && args.includes("worktree") && args.includes("list")) {
            listCalls += 1;
            return ok(
              listCalls === 1
                ? "worktree /product/repo\nHEAD abc\nworktree /product/repo/r6d\n"
                : "worktree /product/repo\nHEAD abc\nworktree /product/repo/r6d\nworktree /product/repo/.worktrees/nested\n"
            );
          }
          return undefined;
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      const buildEvent = events.find((event) => event.step === "build" && event.outcome === "failed");
      expect(String(buildEvent?.reason)).toContain("build registered new git worktrees");
      expect(String(buildEvent?.reason)).toContain("/product/repo/.worktrees/nested");
      expect(events.some((event) => event.step === "verify")).toBe(false);
      expect(events.some((event) => event.step === "ship")).toBe(false);
    });
  });

  it("skips items that depend on an item that failed or was not shipped and records why", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        items: [r6dItem, r10cItem],
        configOverrides: { maxItemFailures: 1 },
        tirionImpl: async (_request, resultFile) => {
          await mkdir(dirname(resultFile), { recursive: true });
          await writeFile(
            resultFile,
            JSON.stringify({
              usage: { turn: { estimated_usd_micros: 100_000 } },
              outcome: { status: "completed" },
              exit_classification: "success",
              tools: { calls: 1 },
              final_text: "Stopped before implementation: spec conflict."
            }),
            "utf8"
          );
          return ok();
        },
        extraRunner: (request) => {
          const args = request.args ?? [];
          if (request.command === "git" && args.includes("--raw")) return ok("");
          if (request.command === "git" && args.includes("ls-files") && args.includes("--others")) return ok("");
          return undefined;
        }
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      expect(h.tirionRequests).toHaveLength(1);
      expect(h.tirionRequests[0]?.cwd).toBe(join(h.worktreeRoot, "r6d"));
      const events = await readEvents(h.runDir);
      expect(events.some((event) => event.item === "R10c" && event.step === "build")).toBe(false);
      const skippedEntry = events
        .flatMap((event) => (Array.isArray(event.skipped) ? (event.skipped as { id: string; reason: string }[]) : []))
        .find((entry) => entry.id === "R10c");
      expect(skippedEntry?.reason).toContain("dependency not shipped");
      expect(skippedEntry?.reason).toContain("spec conflict");
      const markdown = await readFile(join(h.runDir, "report.md"), "utf8");
      expect(markdown).not.toContain("R10c: [");
    });
  });

  it("counts failed builds toward maxItemFailures", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        tirionImpl: () => ({ exitCode: 1, stdout: "", stderr: "error: broken", timedOut: false })
      });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(0);
      const events = await readEvents(h.runDir);
      expect(await reservations(h.deps)).toEqual([]);
      expect(events.filter((event) => event.step === "build" && event.outcome === "failed")).toHaveLength(2);
      expect(events.filter((event) => event.outcome === "blocked")).toHaveLength(1);
      expect(events.some((event) => event.step === "verify")).toBe(false);
      expect(events.some((event) => event.step === "gate")).toBe(false);
      expect(h.tirionRequests).toHaveLength(2);
    });
  });

  it("exposes path and redactor helpers", () => {
    const paths = createCrewPaths({
      repoRoot: "/r",
      productRepo: "/p",
      worktreeRoot: "/w"
    });
    expect(paths).toEqual({
      repoRoot: "/r",
      productRepo: "/p",
      worktreeRoot: "/w",
      runsDir: "/r/runs",
      stateFile: "/r/state/night.json",
      pidFile: "/r/state/crew.pid"
    });
    const redactor = createCrewRedactor({ DEEPSEEK_API_KEY: "plainsecretvalue" });
    expect(redactor.redactString("secret plainsecretvalue")).toBe("secret [REDACTED]");
    const openference = createCrewRedactor({ OPENFERENCE_API_KEY: "openferencevalue" });
    expect(openference.redactString("key openferencevalue")).toBe("key [REDACTED]");
  });
});

describe("shared infrastructure and day commands", () => {
  it("ships infrastructure first and waits for a merge before picking a feature", async () => {
    await withTempDir(async (dir) => {
      let polls = 0;
      const h = await createHarness(dir, {
        items: [r6dItem, r7aItem],
        configOverrides: { sharedInfrastructure: ["R7a"] },
        untilMinutes: 15,
        extraRunner: ({ command, args }) => {
          if (args?.includes("--no-merged")) return ok("origin/night/unrelated");
          if (command !== "gh" || !args?.includes("all")) return;
          polls++;
          if (polls < 3) return ok("[]");
          return ok(JSON.stringify([{ number: 42, state: "MERGED", headRefName: "night/r7a",
            closedAt: "2025-05-01T22:07:00Z" }]));
        }
      });
      await runCrewNight(h.deps);
      const events = await readEvents(h.runDir);
      const picks = events.filter((e) => e.outcome === "picked");
      expect(picks.map((e) => e.item)).toEqual(["R7a", "R6d"]);
      const worktrees = events.filter((event) => event.outcome === "worktree_created");
      expect(worktrees.map((e) => e.mergedBranches)).toEqual([[], ["night/unrelated"]]);
      expect(events.findIndex((e) => e.step === "patrol")).toBeLessThan(events.indexOf(picks[1]));
      expect((await reservations(h.deps)).map((r) => r.item)).toEqual(["R6d"]);
    });
  });

  it("defers standalone builds when branch discovery fails", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        configOverrides: { sharedInfrastructure: ["R6d"] },
        extraRunner: ({ command }) => command === "gh" ? fail("offline") : undefined
      });
      await runCrewNight(h.deps);
      expect(h.tirionRequests).toHaveLength(0);
      expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain("offline");
    });
  });

  it("reserves, releases and prints conservative day batches without launching the crew", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, { configOverrides: { sharedInfrastructure: ["Store"] } });
      const output: string[] = [];
      const command = (...args: string[]) => runDayCommand(h.deps, args, (line: string) => output.push(line));
      await command("reserve-migration", "Store");
      await command("release-migration", "Store");
      await command("overlap", "R6d", "Store");
      expect(output).toEqual(["00002", "Batch 1  Store  shared infrastructure must merge first",
        "Batch 2  R6d  unknown paths, run alone"]);
      expect(await reservations(h.deps)).toEqual([]);
      await expect(command("reserve-migration")).rejects.toThrow("Expected");
      expect(h.tirionRequests).toHaveLength(0);
    });
  });
});

describe("branch catch-up", () => {
  const open = {
    headRefName: "crew/r6d", number: 12, state: "OPEN", headRefOid: "feature", isCrossRepository: false,
    createdAt: "2025-05-01T20:00:00Z", closedAt: null
  };
  const merged = {
    ...open, number: 13, state: "MERGED", headRefName: "night/r7a", closedAt: "2025-05-01T22:00:02Z"
  };

  async function setup(dir: string, options: HarnessOptions = {}) {
    return createHarness(dir, {
      ...options,
      extraRunner(request) {
        const extra = options.extraRunner?.(request);
        if (extra) return extra;
        const { command, args = [] } = request;
        if (command === "gh" && args.includes("all")) {
          return ok(JSON.stringify([open, merged, { ...open, headRefName: "fix/unrelated" },
            { ...open, headRefName: "night/fork", isCrossRepository: true }]));
        }
        if (command === "gh" && args.includes("state,headRefOid")) return ok(JSON.stringify(open));
        if (command !== "git") return;
        if (args.includes("rev-parse")) return ok("main");
        if (args.includes("merge-base")) return args.at(-1) === "HEAD" ? ok() : fail();
        if (args.includes("remove")) return ok();
      }
    });
  }

  function pushes(h: Harness) {
    return h.runner.requests.filter((r) => r.args?.includes("push")).map((r) => r.args?.slice(2));
  }

  const manual = (h: Harness) => runDayCommand(h.deps, ["catch-up"], () => {});

  it("detects a sibling merge once across patrols and pushes only verified same-repo crew heads", async () => {
    await withTempDir(async (dir) => {
      const h = await setup(dir, { untilMinutes: 22 });
      await runCrewNight(h.deps);
      expect(pushes(h)).toEqual([["push", "origin", "HEAD:refs/heads/crew/r6d"]]);
      expect(h.tirionRequests).toHaveLength(0);
      const calls = h.runner.requests.map((r) => [r.command, ...r.args ?? []].join(" "));
      expect(calls.some((line) => line.includes("rebase"))).toBe(false);
      const index = (text: string) => calls.findIndex((line) => line.includes(text));
      expect(index("merge --no-edit origin/main")).toBeGreaterThan(index("worktree add --detach"));
      expect(index("golangci-lint run")).toBeLessThan(index("push origin"));
      expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain("catch-up R6d pushed (clean)");
    });
  });

  it("continues with the next open branch when the first push fails", async () => {
    await withTempDir(async (dir) => {
      const second = { ...open, number: 14, headRefName: "night/e2", headRefOid: "other" };
      const h = await setup(dir, {
        extraRunner: ({ args }) => {
          if (args?.includes("all")) return ok(JSON.stringify([open, merged, second]));
          if (args?.includes("14")) return ok(JSON.stringify(second));
          if (args?.includes("HEAD:refs/heads/crew/r6d")) return fail("push rejected");
        }
      });
      expect(await manual(h)).toBe(1);
      expect(pushes(h).map((args) => args?.at(-1))).toEqual(["HEAD:refs/heads/crew/r6d", "HEAD:refs/heads/night/e2"]);
      expect(h.tirionRequests).toHaveLength(0);
      const outcomes = (await readEvents(h.runDir)).filter((event) => event.step === "catch-up");
      expect(outcomes.map((event) => event.outcome)).toEqual(["failed", "pushed"]);
    });
  });

  it("fixes a merge conflict once, verifies the resolution and includes the spend in both reports", async () => {
    await withTempDir(async (dir) => {
      const h = await setup(dir, {
        extraRunner: ({ args }) => {
          if (args?.includes("merge")) return fail("conflict");
          if (args?.includes("--diff-filter=U")) return ok("internal/api/api.go");
        }
      });
      expect(await manual(h)).toBe(0);
      expect(h.tirionRequests).toHaveLength(1);
      const args = h.tirionRequests[0].args!;
      expect(args).toContain("--max-model-requests");
      expect(await readFile(args.at(-1)!.slice(1), "utf8")).toContain("merge conflict: internal/api/api.go");
      expect(pushes(h)).toHaveLength(1);
      const fixes = (await readEvents(h.runDir)).filter((event) => event.step === "catch-up-fix");
      expect(fixes).toMatchObject([{ outcome: "started" }, { outcome: "succeeded", costUsd: 1 }]);
      for (const ext of ["html", "md"]) {
        const report = await readFile(join(h.runDir, "report." + ext), "utf8");
        expect(report).toContain("catch-up R6d pushed (merge conflict)");
        expect(report).toContain("$1.0000");
      }
    });
  });

  it("runs one fix and verifies again for a broken local check", async () => {
    await withTempDir(async (dir) => {
      const h = await setup(dir, { gofmtFailCount: 1 });
      expect(await manual(h)).toBe(0);
      expect(h.runner.requests.filter((r) => r.command === "gofmt")).toHaveLength(2);
      expect(h.tirionRequests).toHaveLength(1);
      expect(pushes(h)).toHaveLength(1);
    });
  });

  it("leaves a still-red branch unpushed, avoiding a repeat charge on the same revisions", async () => {
    await withTempDir(async (dir) => {
      const h = await setup(dir, { gofmtFail: true });
      expect(await manual(h)).toBe(1);
      h.clock.advance(24 * 60 * 60_000);
      expect(await manual(h)).toBe(1);
      expect(h.tirionRequests).toHaveLength(1);
      expect(pushes(h)).toEqual([]);
      expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain("catch-up R6d failed");
    });
  });

  it("does not start a paid fix at the cap", async () => {
    await withTempDir(async (dir) => {
      const h = await setup(dir, {
        gofmtFail: true,
        writeEvents: JSON.stringify({ step: "build", item: "Other", outcome: "succeeded", costUsd: 6 }) + "\n"
      });
      expect(await manual(h)).toBe(1);
      expect(h.tirionRequests).toHaveLength(0);
      expect(pushes(h)).toEqual([]);
      expect(await readFile(join(h.runDir, "report.html"), "utf8")).toContain("spend cap reached");
    });
  });

  it.each(["git error", "changed", "current", "forge error"])("handles %s without a fix or push", async (mode) => {
    await withTempDir(async (dir) => {
      const h = await setup(dir, { extraRunner: ({ args }) => {
        if (mode === "git error" && args?.includes("merge")) return fail("missing identity");
        if (mode === "changed" && args?.includes("view")) return ok(JSON.stringify({ ...open, headRefOid: "new" }));
        if (mode === "current" && args?.includes("merge-base")) return ok();
        if (mode === "forge error" && args?.includes("all")) return fail("offline");
      } });
      expect(await manual(h)).toBe(mode === "current" ? 0 : 1);
      expect(pushes(h)).toEqual([]);
      expect(h.tirionRequests).toHaveLength(0);
    });
  });
});
