import { spawn as nodeSpawn } from "node:child_process";

export interface CommandRequest {
  command: string;
  args?: readonly string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled?: boolean;
}

export interface CommandRunner {
  run(request: CommandRequest): Promise<CommandResult>;
}

export interface SpawnedProcess {
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  stdin: { end(data?: string): void } | null;
  on(event: "error" | "close", listener: (...args: unknown[]) => void): unknown;
  kill(signal?: string): unknown;
}

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio: ["pipe", "pipe", "pipe"] }
) => SpawnedProcess;

export interface NodeCommandRunnerOptions {
  spawn?: SpawnLike;
  baseEnv?: NodeJS.ProcessEnv;
}

/** Runs git, gh, go and other non-Tirion commands through node:child_process. */
export function createNodeCommandRunner(options: NodeCommandRunnerOptions = {}): CommandRunner {
  const spawnFn = options.spawn ?? (nodeSpawn as unknown as SpawnLike);
  const baseEnv = options.baseEnv ?? process.env;

  return {
    run(request: CommandRequest): Promise<CommandResult> {
      return new Promise<CommandResult>((resolve) => {
        let stdout = "";
        let stderr = "";
        let settled = false;
        let timedOut = false;
        let timer: NodeJS.Timeout | undefined;

        const finish = (exitCode: number, extra?: string): void => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          resolve({ exitCode, stdout, stderr: extra ? `${stderr}${extra}` : stderr, timedOut });
        };

        let child: SpawnedProcess;
        try {
          child = spawnFn(request.command, request.args ?? [], {
            ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
            env: request.env ? { ...baseEnv, ...request.env } : baseEnv,
            stdio: ["pipe", "pipe", "pipe"]
          });
        } catch (error) {
          resolve({ exitCode: 127, stdout: "", stderr: String(error), timedOut: false });
          return;
        }

        child.stdout?.on("data", (chunk) => {
          stdout += String(chunk);
        });
        child.stderr?.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("error", (error) => {
          finish(127, String(error));
        });
        child.on("close", (code) => {
          finish(typeof code === "number" ? code : 1);
        });

        if (request.timeoutMs !== undefined && request.timeoutMs > 0) {
          timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
          }, request.timeoutMs);
        }

        if (child.stdin) {
          child.stdin.end(request.stdin ?? "");
        }
      });
    }
  };
}
