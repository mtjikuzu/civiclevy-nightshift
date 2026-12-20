import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SqliteOmegaDurableTaskJournalStore, SqliteWorkflowRunStore } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { runCrewNight } from "../src/crew.js";
import { createHarness, r6dItem, r7aItem, readEvents } from "./crew-harness.js";
import { ok, withTempDir } from "./helpers.js";

const fixture = fileURLToPath(new URL("./fixtures/crash-night.ts", import.meta.url));
const threadId = "night-shift/2025-05-01";

async function interrupt(dir: string, stop: string) {
  const child = spawnSync(process.execPath, ["--import", "tsx", fixture, dir, stop], {
    encoding: "utf8", timeout: 15_000
  });
  expect(child.signal, child.stderr).toBe("SIGKILL");
  const file = join(dir, "state", "omega.sqlite");
  const runs = await SqliteWorkflowRunStore.open(file);
  const journal = await SqliteOmegaDurableTaskJournalStore.open(file);
  try {
    const [record] = await runs.listByThread(threadId);
    const node = stop === "after-build" ? "build" : stop;
    expect(record.run.checkpoints.at(-1)?.nextNodeIds).toEqual([node]);
    expect((await journal.list()).find((entry) => entry.metadata?.workflowNodeId === node)?.status)
      .toBe(stop === "after-build" ? "succeeded" : "started");
    return record.id;
  } finally {
    journal.close();
    runs.close();
  }
}

describe("durable night workflow", () => {
  it.each(["build", "ship", "verify", "after-build"])("resumes after a hard kill at %s", async (stop) => {
    await withTempDir(async (dir) => {
      const runId = await interrupt(dir, stop);
      const h = await createHarness(dir, {
        clockStart: "2025-05-02T00:01:00", items: [r6dItem, r7aItem], untilMinutes: 60
      });
      const result = await runCrewNight(h.deps);
      expect(result.workflow).toMatchObject({ threadId, runId });
      expect(result.checkpoint.step).toBe("done");
      expect(h.clock.now()).toEqual(new Date("2025-05-02T00:08:00"));
      h.clock.advance(60_000);
      expect(await runCrewNight(h.deps)).toEqual(result);
      const runDir = join(dir, "runs", result.night);
      const events = await readEvents(runDir);
      const first = events.filter((event) => event.item === "R6d");
      for (const outcome of ["picked", "session_recorded", "worktree_created"]) {
        expect(first.filter((event) => event.outcome === outcome)).toHaveLength(1);
      }
      expect(first.filter((event) => event.step === "plan")).toHaveLength(1);
      expect(h.tirionRequests.map((request) => request.cwd)).toEqual([join(h.worktreeRoot, "r7a")]);
      const shipped = events.filter((event) => event.step === "ship" && event.outcome === "shipped");
      const deferred = first.filter((event) => event.outcome === "deferred");
      if (stop === "verify" || stop === "after-build") {
        expect(deferred).toEqual([]);
        expect(first.filter((event) => event.step === "verify")).toHaveLength(1);
        expect(h.runner.requests.some((call) => call.command === "gofmt" && call.cwd?.endsWith("r6d"))).toBe(true);
        expect(shipped.map((event) => event.item)).toEqual(["R6d", "R7a"]);
      } else {
        expect(deferred).toMatchObject([{ step: stop, item: "R6d", journalReplayBlocked: true }]);
        expect(shipped.map((event) => event.item)).toEqual(["R7a"]);
        expect(h.runner.requests.filter((call) => call.args?.includes("push"))).toHaveLength(1);
        expect(h.runner.requests.filter((call) => call.args?.includes("create"))).toHaveLength(1);
        for (const ext of ["md", "html"]) {
          const report = await readFile(join(runDir, "report." + ext), "utf8");
          expect(report.split("Needs you").at(-1)).toContain(stop + " R6d deferred");
        }
      }
    });
  });

  it("leaves an interrupted catch-up for review and checks the next branch", async () => {
    await withTempDir(async (dir) => {
      const runId = await interrupt(dir, "catch-up");
      const h = await createHarness(dir, {
        clockStart: "2025-05-02T00:01:00", items: [r6dItem, r7aItem],
        extraRunner: ({ args }) => args?.includes("merge-base") ? ok() : undefined
      });
      const result = await runCrewNight(h.deps);
      expect(result.workflow.runId).toBe(runId);
      expect(h.runner.requests.filter(({ args }) => args?.includes("merge-base")).map(({ args }) => args?.at(-1)))
        .toEqual(["two"]);
      const events = await readEvents(join(dir, "runs", result.night));
      expect(events.filter((e) => e.step === "catch-up")).toMatchObject([
        { item: "R6d", outcome: "deferred", journalReplayBlocked: true },
        { item: "R7a", outcome: "current" }
      ]);
    });
  });

  it("writes the deterministic report after an interrupted summary without another model call", async () => {
    await withTempDir(async (dir) => {
      const runId = await interrupt(dir, "summary");
      let calls = 0;
      const h = await createHarness(dir, {
        clockStart: "2025-05-02T00:09:00",
        reportAgentRunner: async () => { calls++; return { content: "Unexpected", costUsd: 1 }; }
      });
      const result = await runCrewNight(h.deps);
      expect(result.workflow.runId).toBe(runId);
      expect(calls).toBe(0);
      expect(h.runner.requests).toEqual([]);
      expect(await readFile(join(dir, "runs", result.night, "report.md"), "utf8")).toContain("summary deferred");
    });
  });
});
