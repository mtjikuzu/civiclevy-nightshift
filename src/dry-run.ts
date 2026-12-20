import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandRunner } from "./command.js";
import { createCrewPaths, createCrewRedactor, runCrewNight, type RunCrewResult } from "./crew.js";
import { SqliteOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { workflowDatabase } from "./workflow.js";
import { loadBacklogFiles } from "./backlog.js";
import { expandHome } from "./config.js";
import { emptyLedger, eventsSpendUsd, parseEventsJsonl } from "./ledger.js";
import { pickItem } from "./pick.js";
import { deterministicTaskPrompt } from "./task-template.js";
import type { BacklogItem, CrewConfig, Ledger } from "./types.js";

export interface DryRunOptions {
  config: CrewConfig;
  productRepo: string;
  fallbackDir: string;
  home?: string;
  hours?: number;
  ledger?: Ledger;
  readFileImpl?: (path: string) => Promise<string>;
  print?: (text: string) => void;
}

export interface DryRunResult {
  item: BacklogItem;
  task: string;
  workflow: RunCrewResult["workflow"];
  branch: string;
  worktreePath: string;
}

/** Preview the real pick and prompt, then exercise a complete offline night with that one item. */
export async function runDryRun(options: DryRunOptions): Promise<DryRunResult> {
  const print = options.print ?? ((text: string) => process.stdout.write(`${text}\n`));
  const items = await loadBacklogFiles({
    productRepo: options.productRepo,
    fallbackDir: options.fallbackDir,
    ...(options.readFileImpl ? { readFileImpl: options.readFileImpl } : {})
  }).catch((error): BacklogItem[] => {
    if (options.readFileImpl || error.code !== "ENOENT") throw error;
    print("Product specs unavailable. Using an offline example item.");
    return [{
      id: "Demo", title: "Exercise the night crew", source: "roadmap", estimateMinutes: null,
      dependencies: [], description: "Verify an example change.", cases: [], order: 0
    }];
  });
  const result = pickItem({
    items,
    completed: options.config.completedItems,
    sharedInfrastructure: options.config.sharedInfrastructure,
    ledger: options.ledger ?? emptyLedger(),
    maxFailures: options.config.maxItemFailures
  });
  if (!result.picked) {
    throw new Error("No pickable backlog item for the dry run");
  }
  const item = result.picked;
  const branch = `night/${item.id.toLowerCase()}`;
  const worktreeRoot = expandHome(options.config.worktreeRoot, options.home);
  const worktreePath = join(worktreeRoot, item.id.toLowerCase());
  const task = deterministicTaskPrompt(item, {
    worktreePath,
    branch,
    productRepo: options.productRepo
  });
  print(`Dry run: picked ${item.id} · ${item.title}`);
  print(`Branch: ${branch}`);
  print(`Worktree: ${worktreePath}`);
  print("Model call: skipped (deterministic template)");
  print("");
  print("---");
  print(task);
  const workflow = await simulateNight(options, item, print);
  return { item, task, branch, worktreePath, workflow };
}

// No command is executed. These responses exercise the production verification,
// branch lookup, push, polling and report paths against an isolated temporary root.
const simulatedRunner: CommandRunner = {
  async run({ command, args = [] }) {
    let stdout = "";
    if (command === "git" && args.includes("--raw")) stdout = ":100644 100644 0000000 0000000 M\tmain.go\n";
    if (command === "git" && args.includes("status")) stdout = " M main.go\n";
    if (command === "go" && args.includes("test")) {
      stdout = "--- PASS: TestExample (0.00s)\nok  example.org/app\t0.1s\tcoverage: 100.0% of statements";
    }
    if (command === "gh") {
      if (args[1] === "list") stdout = "[]";
      if (args[1] === "create") stdout = "https://example.invalid/crew/demo/pull/1";
      if (args[1] === "view") stdout = JSON.stringify([{ name: "ci", state: "SUCCESS", bucket: "pass" }]);
    }
    if (command === "tirion") {
      const file = args[args.indexOf("--result-file") + 1];
      await writeFile(file, JSON.stringify({
        usage: { turn: { estimated_usd_micros: 0 } }, outcome: { status: "completed" },
        exit_classification: "success", final_text: "Simulated change."
      }));
    }
    return { stdout, stderr: "", exitCode: 0, timedOut: false };
  }
};

async function simulateNight(options: DryRunOptions, item: BacklogItem, print: (line: string) => void) {
  const root = await mkdtemp(join(tmpdir(), "night-shift-dry-"));
  try {
    const paths = createCrewPaths({ repoRoot: root, productRepo: join(root, "product"), worktreeRoot: join(root, "trees") });
    let time = Date.now();
    const result = await runCrewNight({
      config: { ...options.config, productRepo: paths.productRepo, completedItems: item.dependencies },
      paths, env: {}, redactor: createCrewRedactor({}),
      clock: { now: () => new Date(time) }, sleeper: { async sleep(ms) { time += ms; } },
      runner: simulatedRunner, tirionRunner: simulatedRunner,
      sonar: {
        async qualityGate() { return "OK"; },
        async openIssues() { return { available: true, count: 0, issues: [] }; }
      },
      loadBacklogImpl: async () => [item]
    }, { hours: options.hours });
    const events = parseEventsJsonl(await readFile(join(paths.runsDir, result.night, "events.jsonl"), "utf8"));
    const { threadId, runId, supersteps, checkpoints } = result.workflow;
    const store = await SqliteOmegaDurableTaskJournalStore.open(workflowDatabase(paths.stateDir));
    let journaled: number;
    try {
      journaled = (await store.list({ status: "succeeded" })).length;
    } finally {
      store.close();
    }
    const patrols = events.filter((event) => event.step === "patrol").length;
    const shipped = events.filter((event) => event.step === "ship" && event.outcome === "shipped").length;
    if (!journaled || result.exitCode || (options.hours !== 0 && !shipped) || events.some((event) => event.outcome === "deferred")) {
      throw new Error("Incomplete dry run: " + events.map((event) => event.step + "/" + event.outcome).join(", "));
    }
    print("Omega " + threadId + " (" + runId + ")");
    print(supersteps + " supersteps, " + checkpoints + " SQLite checkpoints retained, " +
      journaled + " completed tools in the durable journal");
    print(shipped + " simulated shipment" + (shipped === 1 ? "" : "s") + ", " +
      patrols + " patrol" + (patrols === 1 ? "" : "s") + ", Markdown and HTML written, $" +
      eventsSpendUsd(events).toFixed(4) + " spent. Temporary state removed on exit.");
    return result.workflow;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
