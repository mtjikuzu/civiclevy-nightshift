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

interface PatrolTests {
  testOutcome: "passed" | "failed" | "flaky";
  testExcerpt: string;
}

function excerpt(parts: readonly string[]): string {
  return parts
    .join("\n")
    .trim()
    .slice(0, 500);
}

async function runPatrolTests(options: PatrolOptions, patrolPath: string): Promise<PatrolTests> {
  const testArgs = ["test", "-count=1", "-race", "./..."];
  const first = await options.runner.run({
    command: "go",
    args: testArgs,
    cwd: patrolPath,
    env: TEST_ENV,
    timeoutMs: options.timeoutMs
  });
  if (first.exitCode === 0) return { testOutcome: "passed", testExcerpt: "" };
  const second = await options.runner.run({
    command: "go",
    args: testArgs,
    cwd: patrolPath,
    env: TEST_ENV,
    timeoutMs: options.timeoutMs
  });
  if (second.exitCode === 0) {
    return {
      testOutcome: "flaky",
      testExcerpt: excerpt([first.stderr, first.stdout, "passed on the second run"])
    };
  }
  return {
    testOutcome: "failed",
    testExcerpt: excerpt([first.stderr, first.stdout, second.stderr, second.stdout])
  };
}

async function preparePatrolWorktree(
  options: PatrolOptions,
  patrolPath: string
): Promise<{ ready: boolean; testExcerpt: string }> {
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
    return {
      ready: false,
      testExcerpt: excerpt([
        fetch.stderr,
        fetch.stdout,
        add.stderr,
        add.stdout,
        "could not prepare patrol worktree"
      ])
    };
  }
  return { ready: true, testExcerpt: "" };
}

/** Runs the product's test suite on origin/main and fetches open SonarQube issues. */
export async function runPatrol(options: PatrolOptions): Promise<PatrolResult> {
  const startedAt = options.clock.now().getTime();
  const patrolPath = join(options.worktreeRoot, "patrol-main");
  const prepared = await preparePatrolWorktree(options, patrolPath);
  let tests: PatrolTests;
  if (prepared.ready) tests = await runPatrolTests(options, patrolPath);
  else tests = { testOutcome: "failed", testExcerpt: prepared.testExcerpt };

  const issues = await options.sonar.openIssues();
  let sonarIssueCount: number | null = null;
  if (issues.available) sonarIssueCount = issues.count;
  const result: PatrolResult = {
    testOutcome: tests.testOutcome,
    testExcerpt: tests.testExcerpt,
    sonarAvailable: issues.available,
    sonarIssueCount,
    sonarIssues: issues.issues,
    durationMs: Math.max(0, options.clock.now().getTime() - startedAt)
  };
  if (issues.error !== undefined) result.sonarError = issues.error;
  return result;
}
