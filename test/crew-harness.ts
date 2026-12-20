import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CommandRequest, CommandResult, CommandRunner } from "../src/command.js";
import { formatNightDate } from "../src/clock.js";
import { createCrewPaths, createCrewRedactor, type CrewDependencies } from "../src/crew.js";
import type { PlanDependencies } from "../src/plan.js";
import type { ReportAgentRunner } from "../src/report.js";
import type { BacklogItem, CrewConfig, NightEvent } from "../src/types.js";
import { FakeClock, FakeSleeper, fail, ok, runnerFrom, type RecordingRunner } from "./helpers.js";

const TEST_OUTPUT = [
  "--- PASS: TestA (0.00s)",
  "--- PASS: TestB (0.01s)",
  "ok  example.com/app/internal/old\t0.2s\tcoverage: 91.0% of statements",
  "ok  example.com/app/internal/new\t0.2s\tcoverage: 95.0% of statements"
].join("\n");

export const r6dItem: BacklogItem = {
  id: "R6d",
  title: "Amend the same profile",
  source: "build-pack",
  estimateMinutes: 35,
  dependencies: ["R6c"],
  description: "Use the application workflow for allowed profile changes.",
  cases: ["Given an approved address, when a new address is proposed, then the old address stays effective."],
  order: 0
};

export const r7aItem: BacklogItem = {
  id: "R7a",
  title: "Record the tax rate",
  source: "build-pack",
  estimateMinutes: 20,
  dependencies: [],
  description: "Record a tax rate for a levy.",
  cases: ["Given a levy, when a tax rate is recorded, then the levy uses it."],
  order: 1
};

export const r10cItem: BacklogItem = {
  id: "R10c",
  title: "Convert without duplication",
  source: "build-pack",
  estimateMinutes: 30,
  dependencies: ["R6d"],
  description: "Convert a verified pass into a permanent party.",
  cases: ["Given a verified pass, when it is converted, then one party exists."],
  order: 2
};

export interface HarnessOptions {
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
  writeEvents?: string;
  isAlive?: (pid: number) => boolean;
  extraRunner?: (request: CommandRequest) => CommandResult | undefined;
}

export interface Harness {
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

export async function createHarness(dir: string, options: HarnessOptions = {}): Promise<Harness> {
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

export async function readEvents(runDir: string): Promise<NightEvent[]> {
  const raw = await readFile(join(runDir, "events.jsonl"), "utf8");
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as NightEvent);
}
