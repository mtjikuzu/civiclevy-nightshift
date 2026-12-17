import {
  CommandSubagentRunner,
  LocalSandbox,
  createShellSubagentProfile,
  type SubagentProfile
} from "@future-agi/omega-core";
import type { CommandRequest, CommandResult, CommandRunner } from "./command.js";

export interface OmegaSubagentRequest {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  task?: string;
  stdin?: string;
}

export interface OmegaSubagentSpec {
  profile: SubagentProfile;
  sandbox: LocalSandbox;
}

/**
 * Builds the Omega shell-subagent profile and local sandbox for one run. The sandbox
 * has inheritEnv: false, so the child receives only PATH, HOME, the temp variables
 * and the explicit allowlist in `env`; the timeout is passed both to the sandbox
 * and to the profile.
 */
export function buildOmegaSubagentSpec(request: OmegaSubagentRequest): OmegaSubagentSpec {
  const env = { ...request.env };
  const profile = createShellSubagentProfile({
    id: "civiclevy-agent",
    name: "CivicLevy agent CLI",
    command: request.command,
    args: request.args,
    cwd: request.cwd,
    env,
    timeoutMs: request.timeoutMs
  });
  const sandbox = new LocalSandbox({
    mode: "local",
    root: request.cwd,
    inheritEnv: false,
    env,
    timeoutMs: request.timeoutMs
  });
  return { profile, sandbox };
}

export interface SubagentRunnerLike {
  run(input: {
    task: string;
    stdin?: string;
    profile: SubagentProfile;
    sandbox: LocalSandbox;
  }): Promise<CommandResult>;
}

/**
 * Runs a command through Omega's CommandSubagentRunner in a LocalSandbox that does
 * not inherit the parent environment. Omega supports the explicit allowlist and
 * timeout, so node:child_process is not needed for Tirion.
 */
export async function runOmegaSubagent(
  request: OmegaSubagentRequest,
  runner: SubagentRunnerLike = new CommandSubagentRunner({
    defaultTimeoutMs: request.timeoutMs
  })
): Promise<CommandResult> {
  const spec = buildOmegaSubagentSpec(request);
  const result = await runner.run({
    task: request.task ?? "",
    stdin: request.stdin ?? "",
    profile: spec.profile,
    sandbox: spec.sandbox
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut
  };
}

/** Adapts Omega subagent supervision to the crew's CommandRunner interface. */
export function createOmegaSubagentCommandRunner(options?: {
  runSubagent?: typeof runOmegaSubagent;
}): CommandRunner {
  const runSubagent = options?.runSubagent ?? runOmegaSubagent;
  return {
    async run(request: CommandRequest): Promise<CommandResult> {
      const args = [...(request.args ?? [])];
      return runSubagent({
        command: request.command,
        args,
        cwd: request.cwd ?? process.cwd(),
        env: request.env ?? {},
        timeoutMs: request.timeoutMs ?? 0,
        task: "",
        stdin: request.stdin ?? ""
      });
    }
  };
}
