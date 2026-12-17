import { afterEach, describe, expect, it, vi } from "vitest";
import { createNodeCommandRunner, type SpawnLike, type SpawnedProcess } from "../src/command.js";

interface FakeChild {
  proc: SpawnedProcess;
  emitStdout(chunk: string): void;
  emitStderr(chunk: string): void;
  emit(event: "error" | "close", ...args: unknown[]): void;
  stdoutEnded: boolean;
  killed: string[];
}

function fakeChild(): FakeChild {
  const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
  const stdoutListeners: ((chunk: Buffer | string) => void)[] = [];
  const stderrListeners: ((chunk: Buffer | string) => void)[] = [];
  let stdinEnded = false;
  const killed: string[] = [];
  const proc: SpawnedProcess = {
    stdout: { on: (_event, listener) => stdoutListeners.push(listener) },
    stderr: { on: (_event, listener) => stderrListeners.push(listener) },
    stdin: {
      end: () => {
        stdinEnded = true;
      }
    },
    on: (event, listener) => {
      listeners[event] = listeners[event] ?? [];
      listeners[event]?.push(listener);
      return proc;
    },
    kill: (signal) => {
      killed.push(signal ?? "SIGTERM");
      return true;
    }
  };
  return {
    proc,
    emitStdout: (chunk) => stdoutListeners.forEach((listener) => listener(chunk)),
    emitStderr: (chunk) => stderrListeners.forEach((listener) => listener(chunk)),
    emit: (event, ...args) => listeners[event]?.forEach((listener) => listener(...args)),
    get stdoutEnded() {
      return stdinEnded;
    },
    killed
  };
}

describe("node command runner", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("collects stdout/stderr, merges env, passes cwd and closes stdin", async () => {
    const child = fakeChild();
    const calls: unknown[] = [];
    const spawn: SpawnLike = (command, args, options) => {
      calls.push({ command, args, options });
      return child.proc;
    };
    const runner = createNodeCommandRunner({ spawn, baseEnv: { BASE: "1", PATH: "/bin" } });
    const promise = runner.run({
      command: "git",
      args: ["status"],
      cwd: "/repo",
      env: { EXTRA: "2" },
      stdin: "input"
    });
    child.emitStdout("out");
    child.emitStderr("err");
    child.emit("close", 0);
    const result = await promise;
    expect(result).toEqual({ exitCode: 0, stdout: "out", stderr: "err", timedOut: false });
    expect(child.stdoutEnded).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      command: "git",
      args: ["status"],
      options: { cwd: "/repo", env: { BASE: "1", PATH: "/bin", EXTRA: "2" }, stdio: ["pipe", "pipe", "pipe"] }
    });
  });

  it("handles non-zero exit, missing stdio and duplicate close events", async () => {
    const listeners: Record<string, (...args: unknown[]) => void> = {};
    const proc: SpawnedProcess = {
      stdout: null,
      stderr: null,
      stdin: null,
      on: (event, listener) => {
        listeners[event] = listener as (...args: unknown[]) => void;
        return proc;
      },
      kill: () => true
    };
    const runner = createNodeCommandRunner({
      spawn: () => proc,
      baseEnv: {}
    });
    const promise = runner.run({ command: "x" });
    listeners.close?.(2);
    listeners.close?.(0);
    const result = await promise;
    expect(result.exitCode).toBe(2);
  });

  it("reports spawn errors and thrown spawn failures", async () => {
    const child = fakeChild();
    const runner = createNodeCommandRunner({ spawn: () => child.proc, baseEnv: {} });
    const promise = runner.run({ command: "missing" });
    child.emit("error", new Error("ENOENT"));
    child.emit("close", 0);
    const result = await promise;
    expect(result.exitCode).toBe(127);
    expect(result.stderr).toContain("ENOENT");

    const throwing = createNodeCommandRunner({
      spawn: () => {
        throw new Error("spawn exploded");
      },
      baseEnv: {}
    });
    const thrown = await throwing.run({ command: "x" });
    expect(thrown.exitCode).toBe(127);
    expect(thrown.stderr).toContain("spawn exploded");
  });

  it("kills a timed-out command and marks the result timedOut", async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    const runner = createNodeCommandRunner({ spawn: () => child.proc, baseEnv: {} });
    const promise = runner.run({ command: "slow", timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(child.killed).toEqual(["SIGKILL"]);
    child.emit("close", 1);
    const result = await promise;
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(1);
  });

  it("defaults a non-numeric close code to exit 1", async () => {
    const child = fakeChild();
    const runner = createNodeCommandRunner({ spawn: () => child.proc, baseEnv: {} });
    const promise = runner.run({ command: "x" });
    child.emit("close", null);
    expect((await promise).exitCode).toBe(1);
  });
});
