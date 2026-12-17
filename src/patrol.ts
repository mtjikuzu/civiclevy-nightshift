import { join } from "node:path";
import type { CommandRunner } from "./command.js";
import type { Clock } from "./clock.js";
import type { SonarIssue, SonarService } from "./sonar.js";
import { TEST_ENV } from "./verify.js";

export interface PatrolOptions {
  runner: CommandRunner;
  sonar: SonarService;
  repoPath: string;
  worktreeRoot: string;
  timeoutMs: number;
  clock: Clock;
}

export interface PatrolResult {
  testOutcome: "passed" | "failed" | "flaky";
  testExcerpt: string;
  sonarAvailable: boolean;
  sonarIssueCount: number | null;
  sonarIssues: SonarIssue[];
  sonarError?: string;
  durationMs: number;
}

function excerpt(parts: readonly string[]): string {
  return parts
    .join("\n")
    .trim()
    .slice(0, 500);
}

/** Runs the product's test suite on origin/main and fetches open SonarQube issues. */
export async function runPatrol(options: PatrolOptions): Promise<PatrolResult> {
  const startedAt = options.clock.now().getTime();
  const patrolPath = join(options.worktreeRoot, "patrol-main");

  let testOutcome: PatrolResult["testOutcome"] = "passed";
  let testExcerpt = "";

  const fetch = await options.runner.run({
    command: "git",
    args: ["-C", options.repoPath, "fetch", "origin"],
    timeoutMs: options.timeoutMs
  });
  await options.runner.run({
    command: "git",
    args: ["-C", options.repoPath, "worktree", "remove", "--force", patrolPath],
    timeoutMs: options.timeoutMs
  });
  const add = await options.runner.run({
    command: "git",
    args: ["-C", options.repoPath, "worktree", "add", "--force", "--detach", patrolPath, "origin/main"],
    timeoutMs: options.timeoutMs
  });

  if (fetch.exitCode !== 0 || add.exitCode !== 0) {
    testOutcome = "failed";
    testExcerpt = excerpt([fetch.stderr, fetch.stdout, add.stderr, add.stdout, "could not prepare patrol worktree"]);
  } else {
    const testArgs = ["test", "-count=1", "-race", "./..."];
    const first = await options.runner.run({
      command: "go",
      args: testArgs,
      cwd: patrolPath,
      env: TEST_ENV,
      timeoutMs: options.timeoutMs
    });
    if (first.exitCode === 0) {
      testOutcome = "passed";
    } else {
      const second = await options.runner.run({
        command: "go",
        args: testArgs,
        cwd: patrolPath,
        env: TEST_ENV,
        timeoutMs: options.timeoutMs
      });
      if (second.exitCode === 0) {
        testOutcome = "flaky";
        testExcerpt = excerpt([first.stderr, first.stdout, "passed on the second run"]);
      } else {
        testOutcome = "failed";
        testExcerpt = excerpt([first.stderr, first.stdout, second.stderr, second.stdout]);
      }
    }
  }

  const issues = await options.sonar.openIssues();
  return {
    testOutcome,
    testExcerpt,
    sonarAvailable: issues.available,
    sonarIssueCount: issues.available ? issues.count : null,
    sonarIssues: issues.issues,
    ...(issues.error !== undefined ? { sonarError: issues.error } : {}),
    durationMs: Math.max(0, options.clock.now().getTime() - startedAt)
  };
}
