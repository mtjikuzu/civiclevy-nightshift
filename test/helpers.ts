import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedModel, type ScriptedTurn } from "@future-agi/omega-core/testing";
import type { Clock, Sleeper } from "../src/clock.js";
import type { CommandRequest, CommandResult, CommandRunner } from "../src/command.js";

export function ok(stdout = "", extra: Partial<CommandResult> = {}): CommandResult {
  return { exitCode: 0, stdout, stderr: "", timedOut: false, ...extra };
}

export function fail(stderr = "failed", exitCode = 1, extra: Partial<CommandResult> = {}): CommandResult {
  return { exitCode, stdout: "", stderr, timedOut: false, ...extra };
}

export interface RecordingRunner extends CommandRunner {
  requests: CommandRequest[];
}

export function runnerFrom(
  handler: (request: CommandRequest) => CommandResult | Promise<CommandResult>
): RecordingRunner {
  const requests: CommandRequest[] = [];
  return {
    requests,
    async run(request: CommandRequest): Promise<CommandResult> {
      requests.push(request);
      return handler(request);
    }
  };
}

export function scriptedBudgetModel(turns: ScriptedTurn[], id = "deepseek:test-model") {
  return scriptedModel({
    id,
    turns,
    honorsMaxOutputTokens: true,
    hardBudget: { estimateInputTokens: () => 50 }
  });
}

export class FakeClock implements Clock {
  constructor(private current: Date) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
  set(iso: string): void {
    this.current = new Date(iso);
  }
}

export class FakeSleeper implements Sleeper {
  readonly sleeps: number[] = [];
  constructor(private readonly clock: FakeClock) {}
  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.clock.advance(ms);
  }
}

export async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "nightshift-test-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function fixturePath(name: string): string {
  return join(process.cwd(), "test", "fixtures", name);
}

export async function readFixture(name: string): Promise<string> {
  return readFile(fixturePath(name), "utf8");
}
