import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatNightDate } from "../src/clock.js";
import { createCrewPaths, createCrewRedactor, runCrewNight } from "../src/crew.js";
import { runDayCommand } from "../src/day.js";
import { reservations, reserveMigration } from "../src/migration.js";
import type { SonarService } from "../src/sonar.js";
import { PidLockError } from "../src/state.js";
import type { NightEvent } from "../src/types.js";
import { fail, ok, withTempDir } from "./helpers.js";

import {
  createHarness, readEvents, r6dItem, r7aItem, r10cItem, type HarnessOptions, type Harness
} from "./crew-harness.js";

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

      const cp = result.checkpoint;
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
      expect(result.checkpoint.step).toBe("done");
    });
  });

  it("reuses a checked open pull request without creating or pushing again", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, { existingPr: true });
      await runCrewNight(h.deps);
      expect(h.runner.requests.some(({ args }) => args?.includes("push") || args?.includes("create"))).toBe(false);
      expect((await readEvents(h.runDir)).find((event) => event.step === "ship")).toMatchObject({
        outcome: "shipped", existing: true
      });
    });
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
      expect(result.checkpoint.step).toBe("done");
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
      const summary = "Quiet night.";
      const events: NightEvent[] = [
        { ts: start.toISOString(), step: "report", item: null, outcome: "agent", summary, costUsd: 0.05 }
      ];
      if (written) events.push({ ts: start.toISOString(), step: "report", item: null, outcome: "written" });
      const h = await createHarness(dir, {
        untilMinutes: 0,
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
      await runCrewNight(h.deps);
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

  it("keeps completed threads closed and starts a new workflow the next night", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir);
      const first = await runCrewNight(h.deps);
      const repeat = await runCrewNight(h.deps);
      expect(repeat.workflow).toEqual(first.workflow);
      expect(h.tirionRequests).toHaveLength(1);
      h.clock.advance(86_400_000);
      const next = await runCrewNight(h.deps);
      expect(next.night).not.toBe(first.night);
      expect(next.workflow.runId).not.toBe(first.workflow.runId);
      expect(next.workflow.threadId).toBe("night-shift/" + next.night);
    });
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
      stateDir: "/r/state",
      pidFile: "/r/state/crew.pid"
    });
    const redactor = createCrewRedactor({ DEEPSEEK_API_KEY: "plainsecretvalue" });
    expect(redactor.redactString("secret plainsecretvalue")).toBe("secret [REDACTED]");
    const commandcode = createCrewRedactor({ COMMANDCODE_API_KEY: "commandcodevalue" });
    expect(commandcode.redactString("key commandcodevalue")).toBe("key [REDACTED]");
    const sonar = createCrewRedactor({ SONARQUBE_TOKEN: "mcpvalue", SONAR_TOKEN: "scannervalue" });
    expect(sonar.redactString("mcpvalue scannervalue")).toBe("[REDACTED] [REDACTED]");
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

describe("workflow boundaries", () => {
  it("checks overlapping hot paths before starting a build alongside a day reservation", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        items: [r6dItem, r7aItem],
        configOverrides: {
          hotPaths: ["internal/store/store.go"],
          itemPaths: { R6d: ["internal/store/store.go"], R7a: ["internal/store/store.go"] }
        }
      });
      await reserveMigration(h.deps, "R7a");
      await runCrewNight(h.deps);
      expect(h.tirionRequests).toEqual([]);
      expect(await readEvents(h.runDir)).toContainEqual(expect.objectContaining({ item: "R6d", outcome: "overlap" }));
    });
  });

  it("loads the local specs and runs the planner with a redacted task in the SQLite journal", async () => {
    await withTempDir(async (dir) => {
      const secret = "very-private-key-for-tests";
      const h = await createHarness(dir, {
        envOverrides: { DEEPSEEK_API_KEY: secret },
        planAgentRunner: async () => ({ content: "Test " + secret, costUsd: 0.1 })
      });
      const specs = join(dir, ".ref", "product");
      await mkdir(specs, { recursive: true });
      await writeFile(join(specs, "registry-build-pack.md"), "## 5. Build backlog\n\n**R6d · Amend** | 35 min | Depends on R6c\n");
      await writeFile(join(specs, "roadmap-v1.2.md"), "");
      delete h.deps.loadBacklogImpl;
      await runCrewNight(h.deps);
      const db = await readFile(join(dir, "state", "omega.sqlite"));
      expect(db.includes(secret)).toBe(false);
      expect(db.includes("[REDACTED]")).toBe(true);
      expect(await readFile(join(h.runDir, "tasks", "R6d-task.md"), "utf8")).toContain("Test [REDACTED]");
    });
  });

  it("honours the item failure limit across nights even without a blocked event", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, {
        writeEvents: JSON.stringify({ step: "gate", item: "R6d", outcome: "failed", reason: "failed checks" }) + "\n",
        configOverrides: { maxItemFailures: 1 }
      });
      await runCrewNight(h.deps);
      expect(h.tirionRequests).toHaveLength(0);
      expect(await readEvents(h.runDir)).toContainEqual(expect.objectContaining({ item: "R6d", outcome: "blocked" }));
    });
  });

  it.each(["status", "add", "commit", "push", "no_changes"])("records a post-ship %s problem and respects the cap", async (failure) => {
    await withTempDir(async (dir) => {
      let fixing = false;
      const h = await createHarness(dir, {
        configOverrides: { budgets: { nightlyUsd: 2, planRunUsd: 0.25, reportRunUsd: 0.25 } },
        extraRunner({ command, args = [] }) {
          if (command === "gh" && args[1] === "view") fixing = true;
          if (!fixing || command !== "git") return;
          if (failure === "no_changes" && args.includes("status")) return ok("");
          if (args.includes(failure)) return fail("rejected");
        }
      });
      h.deps.sonar.qualityGate = async () => "ERROR";
      await runCrewNight(h.deps);
      const events = await readEvents(h.runDir);
      expect(events.filter((event) => event.outcome === "fix_round")).toMatchObject([{
        result: failure === "no_changes" ? "no_changes" : "push_failed",
        trigger: "sonar_gate", pushed: false, costUsd: 1
      }]);
      expect(h.tirionRequests).toHaveLength(2);
      expect(events.find((event) => event.outcome === "spend_cap")?.spendUsd).toBe(2.1);
    });
  });

  it("records a report write failure and never replays that terminal step", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, { untilMinutes: 0 });
      await mkdir(join(h.runDir, "report.md"), { recursive: true });
      const result = await runCrewNight(h.deps);
      expect(result.exitCode).toBe(1);
      expect(await runCrewNight(h.deps)).toEqual(result);
      expect((await readEvents(h.runDir)).filter((e) => e.step === "report").map((e) => e.outcome))
        .toEqual(["agent", "deferred"]);
    });
  });

  it("defers a patrol failure, rests and still writes a report", async () => {
    await withTempDir(async (dir) => {
      const h = await createHarness(dir, { items: [] });
      h.deps.sonar.openIssues = async () => { throw new Error("offline"); };
      expect((await runCrewNight(h.deps)).exitCode).toBe(0);
      expect(await readFile(join(h.runDir, "report.md"), "utf8")).toContain("patrol deferred");
      expect(h.sleeper.sleeps).toEqual([600_000]);
    });
  });
});
