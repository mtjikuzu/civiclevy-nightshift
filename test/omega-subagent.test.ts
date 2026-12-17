import { describe, expect, it } from "vitest";
import {
  buildOmegaSubagentSpec,
  createOmegaSubagentCommandRunner,
  runOmegaSubagent,
  type SubagentRunnerLike
} from "../src/omega-subagent.js";
import type { SubagentProfile } from "@future-agi/omega-core";

describe("omega subagent supervision adapter", () => {
  it("builds a profile and non-inheriting sandbox with explicit env and timeout", () => {
    const spec = buildOmegaSubagentSpec({
      command: "tirion",
      args: ["-C", "/wt", "--prompt", "@/task.md"],
      cwd: "/wt",
      env: { PATH: "/bin", HOME: "/home/n", DEEPSEEK_API_KEY: "sk-key" },
      timeoutMs: 60000
    });
    expect(spec.profile.command).toBe("tirion");
    expect(spec.profile.args).toEqual(["-C", "/wt", "--prompt", "@/task.md"]);
    expect(spec.profile.cwd).toBe("/wt");
    expect(spec.profile.env).toEqual({ PATH: "/bin", HOME: "/home/n", DEEPSEEK_API_KEY: "sk-key" });
    expect(spec.profile.timeoutMs).toBe(60000);
    expect(spec.profile.id).toBe("civiclevy-agent");
    expect(spec.sandbox.mode).toBe("local");
  });

  it("runs through an injected supervisor runner and maps its result", async () => {
    let captured: { task: string; stdin?: string; profile: SubagentProfile } | undefined;
    const runner: SubagentRunnerLike = {
      async run(input) {
        captured = input;
        return { exitCode: 0, stdout: "done", stderr: "", timedOut: false };
      }
    };
    const result = await runOmegaSubagent(
      {
        command: "tirion",
        args: ["-C", "/wt"],
        cwd: "/wt",
        env: { PATH: "/bin" },
        timeoutMs: 1000,
        task: "task",
        stdin: "stdin-text"
      },
      runner
    );
    expect(result).toEqual({ exitCode: 0, stdout: "done", stderr: "", timedOut: false });
    expect(captured?.task).toBe("task");
    expect(captured?.stdin).toBe("stdin-text");
    expect(captured?.profile.command).toBe("tirion");

    await runOmegaSubagent({ command: "tirion", args: [], cwd: "/wt", env: {}, timeoutMs: 1000 }, runner);
    expect(captured?.task).toBe("");
    expect(captured?.stdin).toBe("");
  });

  it("adapts CommandRequest into a supervised subagent request", async () => {
    const calls: unknown[] = [];
    const adapter = createOmegaSubagentCommandRunner({
      runSubagent: async (request) => {
        calls.push(request);
        return { exitCode: 0, stdout: "ok", stderr: "", timedOut: false };
      }
    });
    const result = await adapter.run({
      command: "tirion",
      args: ["--x"],
      cwd: "/wt",
      env: { PATH: "/bin" },
      timeoutMs: 500,
      stdin: ""
    });
    expect(result.stdout).toBe("ok");
    expect(calls[0]).toEqual({
      command: "tirion",
      args: ["--x"],
      cwd: "/wt",
      env: { PATH: "/bin" },
      timeoutMs: 500,
      task: "",
      stdin: ""
    });

    await adapter.run({ command: "tirion" });
    expect(calls[1]).toEqual({
      command: "tirion",
      args: [],
      cwd: process.cwd(),
      env: {},
      timeoutMs: 0,
      task: "",
      stdin: ""
    });
  });
});
