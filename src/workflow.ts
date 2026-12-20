import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import {
  createOmega, createWorkflowCheckpointer, decisionStep, defineWorkflow, outputStep,
  setDefaultToolJournal, SqliteOmegaDurableTaskJournalStore, SqliteWorkflowRunStore,
  toolStep, workflowEdge, workflowLoopEdge, WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY,
  type JsonObject, type WorkflowRunRecord
} from "@future-agi/omega-core";
import { computeClockOut, formatCatIso, formatNightDate } from "./clock.js";
import type { CrewDependencies, RunCrewOptions, RunCrewResult } from "./crew.js";
import type { Checkpoint, NightStep } from "./types.js";

type Step = Exclude<NightStep, "done">;
type Action = (current: Checkpoint) => Promise<Checkpoint>;
export type NightTools = Record<Step, Action> & { defer: (current: Checkpoint, refused: boolean) => Promise<Checkpoint> };

// Omega allows one process default. Scope the underlying connection to this invocation
// so independent temporary dry runs and tests never share a journal or a closed handle.
const journals = new AsyncLocalStorage<SqliteOmegaDurableTaskJournalStore>();
setDefaultToolJournal(() => {
  const store = journals.getStore();
  return store && { store, runId: "night-shift" };
});

// A forward edge goes directly to the next tool. Back edges (another item, catch-up,
// retry or fix round) share one bounded loop. Only one edge can match per superstep.
const forward: Record<Step, Step[]> = {
  sync: ["catch-up", "pick", "patrol"],
  "catch-up": ["pick"],
  pick: ["plan", "patrol"],
  plan: ["prepare"],
  prepare: ["build"],
  build: ["verify"],
  verify: ["gate"],
  gate: ["ship", "patrol"],
  ship: ["receipt"],
  receipt: ["poll"],
  poll: ["fix"],
  fix: [],
  patrol: ["rest"],
  rest: [],
  sonar: ["summary"],
  summary: ["report"],
  report: []
};

function annotations(name: Step) {
  if (["pick", "plan", "verify", "receipt", "poll", "rest", "sonar"].includes(name)) return { readOnly: true };
  if (name === "sync" || name === "patrol") return { idempotent: true };
  return {};
}

function definition(initial: Checkpoint, tools: NightTools, deps: CrewDependencies, refusals: Set<string>) {
  const steps = Object.keys(forward) as Step[];
  const node = (name: Step) => {
    const update = async (input: JsonObject, action: Action) => {
      const current = input.crew as unknown as Checkpoint;
      if (current.step !== name || current.night !== initial.night) throw new Error("Invalid workflow state");
      const next = await action(current);
      // The journal persists tool results before the checkpoint. Redact at the tool boundary.
      const crew = deps.redactor.redactValue({ ...next, sequence: current.sequence + 1 });
      return { crew: JSON.parse(JSON.stringify(crew)) as JsonObject };
    };
    return toolStep(name, {
      name, description: "Night Shift " + name, inputSchema: { type: "object" },
      returnsCommand: true,
      annotations: annotations(name),
      async execute(input) {
        return { omegaCommand: { update: await update(input, tools[name]) } };
      }
    }, {
      inputFrom: "state",
      // Omega deliberately masks the tool error, including a journal refusal. Treat
      // any such failure conservatively and commit the review decision as state.
      onError: async (_error, input) => ({
        update: await update(input as JsonObject, (current) => tools.defer(current, refusals.delete(name)))
      })
    });
  };
  const enter: Step[] = ["sync", "catch-up", "build", "poll", "patrol"];
  return defineWorkflow({
    id: "night-shift", name: "CivicLevy Night Shift",
    state: { channels: { crew: { reducer: "last", default: initial as unknown as JsonObject } } },
    entryNodeIds: ["dispatch"], outputNodeId: "done",
    steps: [
      decisionStep("dispatch", { inputFrom: "state.crew.step" }),
      ...steps.map(node),
      decisionStep("cycle", { inputFrom: "state.crew.step" }),
      outputStep("done", { inputFrom: "state.crew" })
    ],
    edges: [
      ...enter.map((target) => workflowEdge("dispatch", target, { condition: { equals: target } })),
      ...steps.flatMap((source) => [
        ...forward[source].map((target) =>
          workflowEdge(source, target, { condition: { path: "output.crew.step", equals: target } })),
        ...(["sonar", "summary", "report"].includes(source) ? [] :
          [workflowEdge(source, "cycle", { kind: "fallback" })])
      ]),
      workflowLoopEdge("cycle", "dispatch", { until: { equals: "sonar" }, maxPasses: 1000 }),
      workflowEdge("cycle", "sonar"),
      workflowEdge("report", "done")
    ]
  });
}

interface NightInput {
  night: string;
  startedAt: string;
  clockOut: string;
}

function running(record: WorkflowRunRecord): boolean {
  return typeof record.metadata?.[WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY] === "string";
}

async function activeNight(store: SqliteWorkflowRunStore, now: Date) {
  const today = formatNightDate(now);
  const yesterday = formatNightDate(new Date(now.getTime() - 86_400_000));
  for (const night of [today, yesterday]) {
    const [record] = await store.listByThread("night-shift/" + night, { limit: 1 });
    if (!record) continue;
    const saved = record.input.input as unknown as NightInput;
    // A restart after midnight must keep both the previous date and its original deadline.
    const deadline = new Date(saved.clockOut);
    const interrupted = running(record) && now.getTime() - Date.parse(saved.startedAt) < 86_400_000;
    const sameMorning = formatNightDate(deadline) === today && now.getHours() < 12;
    if (night === today || interrupted || now <= deadline || sameMorning) return { record, saved };
  }
}

function result(record: WorkflowRunRecord): RunCrewResult {
  const checkpoint = record.run.state?.crew as unknown as Checkpoint;
  if (record.status !== "succeeded" || checkpoint?.step !== "done") {
    throw new Error("Night workflow did not complete: " + (record.run.steps.at(-1)?.error ?? record.status));
  }
  return {
    checkpoint, night: checkpoint.night, exitCode: checkpoint.reportFailed ? 1 : 0,
    workflow: { threadId: String(record.metadata?.threadId), runId: record.id,
      supersteps: record.run.supersteps, checkpoints: record.run.checkpoints.length }
  };
}

export function workflowDatabase(stateDir: string): string {
  return join(stateDir, "omega.sqlite");
}

export async function runNightWorkflow(
  deps: CrewDependencies, now: Date, options: RunCrewOptions,
  createTools: (night: string, clockOut: Date) => Promise<NightTools>
): Promise<RunCrewResult> {
  const file = workflowDatabase(deps.paths.stateDir);
  const store = await SqliteWorkflowRunStore.open(file);
  try {
    const active = await activeNight(store, now);
    // A terminal run would seed a NEW lineage on runWorkflow. Never repeat its effects.
    if (active && !running(active.record)) return result(active.record);
    const input = active?.saved ?? {
      night: formatNightDate(now), startedAt: formatCatIso(now),
      clockOut: computeClockOut({ now, env: deps.env, hours: options.hours, defaultHours: deps.config.defaultHours }).toISOString()
    };
    const threadId = "night-shift/" + input.night;
    const journal = await SqliteOmegaDurableTaskJournalStore.open(file);
    try {
      return await journals.run(journal, async () => {
        const tools = await createTools(input.night, new Date(input.clockOut));
        const refusals = new Set<string>();
        const app = createOmega({
          trace: {
            record({ kind, data }) {
              if (kind === "tool.finished" && data.journalReplayBlocked === true) refusals.add(String(data.nodeId));
            }
          }
        });
        const wf = definition({
          night: input.night, startedAt: input.startedAt, step: "sync", retryCount: 0, sequence: 0
        }, tools, deps, refusals);
        const checkpointer = createWorkflowCheckpointer({ store, durability: "sync", maxCheckpoints: 2 });
        await app.runWorkflow(wf, { ...input }, { threadId, checkpointer, maxSupersteps: 20_000 });
        const [saved] = await store.listByThread(threadId, { limit: 1 });
        return result(saved);
      });
    } finally {
      journal.close();
    }
  } finally {
    store.close();
  }
}
