import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildItem,
  buildTirionArgs,
  buildTirionEnv,
  detectRequestCapReached,
  extractBuildExcerpt,
  parseTirionResult,
  readTirionResultFile,
  writeTaskFile
} from "../src/build.js";
import type { CommandResult } from "../src/command.js";
import { FakeClock, ok, runnerFrom, withTempDir } from "./helpers.js";

describe("tirion build step", () => {
  it("filters the environment to the explicit allowlist", () => {
    expect(
      buildTirionEnv({
        PATH: "/bin",
        HOME: "/home/n",
        DEEPSEEK_API_KEY: "sk-secret",
        COMMANDCODE_API_KEY: "cc-secret",
        SONARQUBE_TOKEN: "mcp-secret",
        SONAR_TOKEN: "scanner-only",
        OPENFERENCE_API_KEY: "of-secret",
        CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres",
        AWS_SECRET_ACCESS_KEY: "nope",
        EMPTY: ""
      })
    ).toEqual({
      PATH: "/bin",
      HOME: "/home/n",
      DEEPSEEK_API_KEY: "sk-secret",
      COMMANDCODE_API_KEY: "cc-secret",
      SONARQUBE_TOKEN: "mcp-secret",
      CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres"
    });
  });

  it("builds the hand-launcher command shape and the resume variant", () => {
    const fresh = buildTirionArgs({
      worktreePath: "/wt",
      sessionId: "sess-1",
      timeoutSeconds: 2700,
      resultFile: "/r.json",
      taskFile: "/task.md",
      promptFile: "/task.md",
      resume: false,
      maxModelRequests: 250
    });
    expect(fresh).toEqual([
      "-C",
      "/wt",
      "--access",
      "workspace",
      "--allow-network",
      "--prompt-permission-mode",
      "allow-and-record",
      "--no-memory-auto-save",
      "--max-model-requests",
      "250",
      "--session-id",
      "sess-1",
      "--timeout",
      "2700",
      "--format",
      "text",
      "--result-file",
      "/r.json",
      "--prompt",
      "@/task.md"
    ]);
    const resumed = buildTirionArgs({
      worktreePath: "/wt",
      sessionId: "sess-1",
      timeoutSeconds: 60,
      resultFile: "/r.json",
      taskFile: "/task.md",
      promptFile: "/retry.md",
      resume: true,
      maxModelRequests: 123
    });
    expect(resumed).toContain("--resume");
    expect(resumed).toContain("--resume-existing");
    expect(resumed).not.toContain("--session-id");
    expect(resumed[resumed.indexOf("--max-model-requests") + 1]).toBe("123");
    expect(resumed[resumed.indexOf("--prompt") + 1]).toBe("@/retry.md");
  });

  it("parses result fields with defaults", () => {
    expect(
      parseTirionResult({
        usage: { turn: { estimated_usd_micros: 1_250_000 } },
        outcome: { status: "completed" },
        exit_classification: "success",
        tools: { calls: [{ name: "bash" }] },
        final_text: "All green"
      })
    ).toEqual({
      costUsd: 1.25,
      outcomeStatus: "completed",
      exitClassification: "success",
      toolCalls: [{ name: "bash" }],
      finalText: "All green",
      outcomeReason: "",
      error: ""
    });
    expect(parseTirionResult(null)).toEqual({
      costUsd: 0,
      outcomeStatus: "",
      exitClassification: "unknown",
      toolCalls: [],
      finalText: "",
      outcomeReason: "",
      error: ""
    });
    expect(parseTirionResult({ usage: "bad", tools: 5 })).toEqual({
      costUsd: 0,
      outcomeStatus: "",
      exitClassification: "unknown",
      toolCalls: [],
      finalText: "",
      outcomeReason: "",
      error: ""
    });
  });

  it("detects a model-request cap stop from Tirion's real wording", () => {
    const capped = parseTirionResult({
      exit_classification: "incomplete",
      outcome: { status: "incomplete", reason: "step_limit" },
      final_text: "stopped at the model-request limit (250 of 250 model requests)"
    });
    expect(capped.outcomeReason).toBe("step_limit");
    expect(detectRequestCapReached(capped)).toBe(true);
    expect(
      detectRequestCapReached(
        parseTirionResult({
          exit_classification: "incomplete",
          outcome: { reason: "step_limit" }
        })
      )
    ).toBe(true);
    expect(
      detectRequestCapReached(
        parseTirionResult({
          exit_classification: "failure",
          error: "stopped at the step limit · 10 of 10 steps"
        })
      )
    ).toBe(true);
    expect(
      detectRequestCapReached(
        parseTirionResult({ exit_classification: "completed", final_text: "all done" })
      )
    ).toBe(false);
    expect(detectRequestCapReached(null)).toBe(false);
  });

  it("reads a result file and returns null when missing or corrupt", async () => {
    await withTempDir(async (dir) => {
      const file = join(dir, "result.json");
      expect(await readTirionResultFile(file)).toBeNull();
      await writeFile(file, "not json", "utf8");
      expect(await readTirionResultFile(file)).toBeNull();
      await writeFile(file, JSON.stringify({ exit_classification: "ok", final_text: "done" }), "utf8");
      expect(await readTirionResultFile(file)).toMatchObject({
        exitClassification: "ok",
        finalText: "done"
      });
    });
  });

  it("records the session, runs Tirion and reads cost, classification, tools and final text", async () => {
    await withTempDir(async (dir) => {
      const resultFile = join(dir, "result.json");
      const taskFile = join(dir, "task.md");
      await writeTaskFile(taskFile, "TASK");
      expect(await readFile(taskFile, "utf8")).toBe("TASK");
      const clock = new FakeClock(new Date("2025-05-01T22:00:00.000Z"));
      const runner = runnerFrom((request) => {
        expect(request.command).toBe("tirion");
        expect(request.cwd).toBe("/wt/r6d");
        expect(request.stdin).toBe("");
        expect(request.timeoutMs).toBe(2700000);
        expect(request.env).toEqual({ PATH: "/bin", HOME: "/home/n", DEEPSEEK_API_KEY: "sk-key", COMMANDCODE_API_KEY: "cc-key", SONARQUBE_TOKEN: "mcp-key" });
        expect(request.args).toContain("--session-id");
        clock.advance(5000);
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      });
      const build = await buildItem({
        runner,
        worktreePath: "/wt/r6d",
        sessionId: "sess-9",
        resume: false,
        timeoutSeconds: 2700,
        maxModelRequests: 250,
        resultFile,
        taskFile,
        promptFile: taskFile,
        env: { PATH: "/bin", HOME: "/home/n", DEEPSEEK_API_KEY: "sk-key", COMMANDCODE_API_KEY: "cc-key", SONARQUBE_TOKEN: "mcp-key", OPENFERENCE_API_KEY: "of-key" },
        clock,
        startedAt: new Date("2025-05-01T22:00:00.000Z"),
        readResultFile: async () => ({
          costUsd: 1.5,
          outcomeStatus: "completed",
          exitClassification: "success",
          toolCalls: 12,
          finalText: "summary",
          outcomeReason: "",
          error: ""
        })
      });
      expect(build).toEqual({
        status: "succeeded",
        exitCode: 0,
        costUsd: 1.5,
        costKnown: true,
        outcomeStatus: "completed",
        exitClassification: "success",
        toolCalls: 12,
        finalText: "summary",
        excerpt: "",
        durationMs: 5000,
        requestCapReached: false,
        maxModelRequests: 250
      });
    });
  });

  it("uses --resume with the retry prompt and reads the real result file", async () => {
    await withTempDir(async (dir) => {
      const resultFile = join(dir, "result.json");
      const taskFile = join(dir, "task.md");
      const retryFile = join(dir, "retry.md");
      await writeTaskFile(taskFile, "TASK");
      await writeTaskFile(retryFile, "RETRY");
      const runner = runnerFrom(async (request) => {
        expect(request.args).toContain("--resume");
        expect(request.args).toContain("--resume-existing");
        expect(request.args?.[(request.args?.indexOf("--prompt") ?? 0) + 1]).toBe(`@${retryFile}`);
        await writeFile(
          resultFile,
          JSON.stringify({
            usage: { turn: { estimated_usd_micros: 250_000 } },
            outcome: { status: "completed" },
            exit_classification: "success",
            tools: { calls: 3 },
            final_text: "fixed"
          }),
          "utf8"
        );
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      });
      const fakeNow = new Date("2025-05-01T22:00:10.000Z");
      const build = await buildItem({
        runner,
        worktreePath: "/wt/r6d",
        sessionId: "sess-9",
        resume: true,
        timeoutSeconds: 60,
        maxModelRequests: 60,
        resultFile,
        taskFile,
        promptFile: retryFile,
        env: {},
        clock: { now: () => fakeNow },
        startedAt: new Date("2025-05-01T22:00:00.000Z")
      });
      expect(build.costUsd).toBe(0.25);
      expect(build.finalText).toBe("fixed");
      expect(build.toolCalls).toBe(3);
      expect(build.durationMs).toBe(10000);
    });
  });

  it("reports failed, timed out and cancelled runs with excerpts", async () => {
    await withTempDir(async (dir) => {
      const taskFile = join(dir, "task.md");
      await writeTaskFile(taskFile, "TASK");
      const cases: { result: CommandResult; status: string; excerpt: string }[] = [
        {
          result: { exitCode: 1, stdout: "", stderr: "compile error", timedOut: false },
          status: "failed",
          excerpt: "compile error"
        },
        {
          result: { exitCode: 0, stdout: "out", stderr: "", timedOut: true },
          status: "timed_out",
          excerpt: "tirion timed out after 5s"
        },
        {
          result: { exitCode: 130, stdout: "", stderr: "", timedOut: false, cancelled: true },
          status: "cancelled",
          excerpt: "tirion exited with code 130"
        }
      ];
      for (const scenario of cases) {
        const build = await buildItem({
          runner: runnerFrom(() => scenario.result),
          worktreePath: "/wt",
          sessionId: "s",
          resume: false,
          timeoutSeconds: 5,
          maxModelRequests: 5,
          resultFile: join(dir, "missing.json"),
          taskFile,
          promptFile: taskFile,
          env: {},
          clock: { now: () => new Date("2025-05-01T22:00:00.000Z") },
          startedAt: new Date("2025-05-01T22:00:00.000Z")
        });
        expect(build.status).toBe(scenario.status);
        expect(build.excerpt).toContain(scenario.excerpt);
        expect(build.costKnown).toBe(false);
        expect(build.costUsd).toBe(0);
        expect(build.requestCapReached).toBe(false);
      }
    });
  });

  it("prefers error lines over warning noise and otherwise keeps the tail", () => {
    const warning = "settings warning: unused key\n".repeat(40);
    expect(extractBuildExcerpt(`${warning}error: real failure`)).toBe("error: real failure");
    expect(extractBuildExcerpt(`${warning}error: first\ntirion: failed second`)).toBe(
      "error: first\ntirion: failed second"
    );
    const noErrorLine = `${warning}last line`;
    const excerpt = extractBuildExcerpt(noErrorLine);
    expect(excerpt).toHaveLength(600);
    expect(excerpt.endsWith("last line")).toBe(true);
    expect(excerpt.startsWith("settings warning")).toBe(false);
  });

  it("redacts secrets in a failed build excerpt", async () => {
    await withTempDir(async (dir) => {
      const taskFile = join(dir, "task.md");
      await writeTaskFile(taskFile, "TASK");
      const build = await buildItem({
        runner: runnerFrom(() => ({
          exitCode: 1,
          stdout: "",
          stderr: "warning\nerror: key sk-abcdefghijklmnop rejected",
          timedOut: false
        })),
        worktreePath: "/wt",
        sessionId: "s",
        resume: false,
        timeoutSeconds: 5,
        maxModelRequests: 5,
        resultFile: join(dir, "missing.json"),
        taskFile,
        promptFile: taskFile,
        env: {},
        clock: { now: () => new Date("2025-05-01T22:00:00.000Z") },
        startedAt: new Date("2025-05-01T22:00:00.000Z")
      });
      expect(build.excerpt).toBe("error: key [REDACTED] rejected");
    });
  });

  it("creates the results directory before the Tirion call so build cost is read", async () => {
    await withTempDir(async (dir) => {
      const resultFile = join(dir, "runs", "2025-05-01", "results", "R6d-attempt-1.json");
      const taskFile = join(dir, "task.md");
      await writeTaskFile(taskFile, "TASK");
      const runner = runnerFrom(async () => {
        // The directory must already exist for Tirion to write its result file.
        await writeFile(
          resultFile,
          JSON.stringify({
            usage: { turn: { estimated_usd_micros: 750_000 } },
            outcome: { status: "completed" },
            exit_classification: "success",
            tools: { calls: 1 },
            final_text: "done"
          }),
          "utf8"
        );
        return ok();
      });
      const build = await buildItem({
        runner,
        worktreePath: "/wt/r6d",
        sessionId: "sess-1",
        resume: false,
        timeoutSeconds: 60,
        maxModelRequests: 10,
        resultFile,
        taskFile,
        promptFile: taskFile,
        env: {},
        clock: { now: () => new Date("2025-05-01T22:00:00.000Z") },
        startedAt: new Date("2025-05-01T22:00:00.000Z")
      });
      expect(build.costKnown).toBe(true);
      expect(build.costUsd).toBe(0.75);
    });
  });

  it("treats a completed/success result as required for build success", async () => {
    await withTempDir(async (dir) => {
      const taskFile = join(dir, "task.md");
      await writeTaskFile(taskFile, "TASK");
      const buildWith = async (parsed: Awaited<ReturnType<typeof import("../src/build.js").readTirionResultFile>>) =>
        buildItem({
          runner: runnerFrom(() => ok()),
          worktreePath: "/wt",
          sessionId: "s",
          resume: false,
          timeoutSeconds: 60,
          maxModelRequests: 5,
          resultFile: join(dir, "missing.json"),
          taskFile,
          promptFile: taskFile,
          env: {},
          clock: { now: () => new Date("2025-05-01T22:00:00.000Z") },
          startedAt: new Date("2025-05-01T22:00:00.000Z"),
          readResultFile: async () => parsed
        });
      const wrongOutcome = await buildWith({
        costUsd: 1,
        outcomeStatus: "incomplete",
        exitClassification: "success",
        toolCalls: [],
        finalText: "Stopped early on a spec conflict.",
        outcomeReason: "",
        error: ""
      });
      expect(wrongOutcome.status).toBe("failed");
      expect(wrongOutcome.excerpt).toContain("Stopped early on a spec conflict.");
      const wrongClassification = await buildWith({
        costUsd: 1,
        outcomeStatus: "completed",
        exitClassification: "failure",
        toolCalls: [],
        finalText: "Stopped on conflict.",
        outcomeReason: "",
        error: ""
      });
      expect(wrongClassification.status).toBe("failed");
      expect(wrongClassification.excerpt).toContain("Stopped on conflict.");
      const missing = await buildWith(null);
      expect(missing.status).toBe("failed");
      expect(missing.costKnown).toBe(false);
      expect(missing.excerpt).toContain("missing completed/success result");
    });
  });

  it("marks a build that stopped at the model-request cap", async () => {
    await withTempDir(async (dir) => {
      const taskFile = join(dir, "task.md");
      await writeTaskFile(taskFile, "TASK");
      const build = await buildItem({
        runner: runnerFrom(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false })),
        worktreePath: "/wt",
        sessionId: "s",
        resume: false,
        timeoutSeconds: 60,
        maxModelRequests: 250,
        resultFile: join(dir, "missing.json"),
        taskFile,
        promptFile: taskFile,
        env: {},
        clock: { now: () => new Date("2025-05-01T22:00:00.000Z") },
        startedAt: new Date("2025-05-01T22:00:00.000Z"),
        readResultFile: async () => ({
          costUsd: 0.5,
          outcomeStatus: "incomplete",
          exitClassification: "incomplete",
          toolCalls: 250,
          finalText: "stopped at the model-request limit (250 of 250 model requests)",
          outcomeReason: "step_limit",
          error: ""
        })
      });
      expect(build.requestCapReached).toBe(true);
      expect(build.maxModelRequests).toBe(250);
      expect(build.status).toBe("failed");
      expect(build.costKnown).toBe(true);
    });
  });
});
