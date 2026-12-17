import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandRequest, CommandResult } from "../src/command.js";
import { runPatrol } from "../src/patrol.js";
import type { SonarService } from "../src/sonar.js";
import { FakeClock, fail, ok, runnerFrom } from "./helpers.js";

function sonarStub(available = true): SonarService {
  return {
    async qualityGate() {
      return null;
    },
    async openIssues() {
      return available
        ? {
            available: true,
            count: 3,
            issues: [{ key: "k", message: "fix me", severity: "MAJOR" }]
          }
        : { available: false, count: 0, issues: [], error: "offline" };
    }
  };
}

function patrolRunner(options: {
  fetch?: CommandResult;
  add?: CommandResult;
  testResults?: CommandResult[];
}) {
  let testCalls = 0;
  return runnerFrom((request: CommandRequest): CommandResult => {
    const args = request.args ?? [];
    if (request.command === "git" && args.includes("fetch")) return options.fetch ?? ok();
    if (request.command === "git" && args.includes("remove")) return fail("no such worktree");
    if (request.command === "git" && args.includes("add")) return options.add ?? ok();
    if (request.command === "go" && args.includes("test")) {
      const result = options.testResults?.[testCalls] ?? ok();
      testCalls += 1;
      return result;
    }
    return fail(`unexpected ${request.command}`);
  });
}

describe("patrol", () => {
  it("runs the product test suite on origin/main and fetches Sonar issues", async () => {
    const runner = patrolRunner({ testResults: [ok("ok all")] });
    const clock = new FakeClock(new Date("2025-05-01T23:00:00.000Z"));
    const result = await runPatrol({
      runner,
      sonar: sonarStub(true),
      repoPath: "/repo",
      worktreeRoot: "/worktrees",
      timeoutMs: 1000,
      clock
    });
    expect(result.testOutcome).toBe("passed");
    expect(result.testExcerpt).toBe("");
    expect(result.sonarAvailable).toBe(true);
    expect(result.sonarIssueCount).toBe(3);
    expect(result.sonarIssues).toHaveLength(1);
    expect(result.durationMs).toBe(0);
    const testRequest = runner.requests.find((request) => request.command === "go");
    expect(testRequest?.cwd).toBe(join("/worktrees", "patrol-main"));
    expect(testRequest?.args).toEqual(["test", "-count=1", "-race", "./..."]);
    expect(testRequest?.env).toEqual({
      CGO_ENABLED: "1",
      CIVICLEVY_REQUIRE_DB: "1",
      CIVICLEVY_TEST_DATABASE_URL: "postgres:///postgres?host=/var/run/postgresql"
    });
  });

  it("records flaky tests when the second run passes", async () => {
    const runner = patrolRunner({
      testResults: [fail("--- FAIL: TestFlake"), ok("passed second time")]
    });
    const result = await runPatrol({
      runner,
      sonar: sonarStub(true),
      repoPath: "/repo",
      worktreeRoot: "/worktrees",
      timeoutMs: 1000,
      clock: new FakeClock(new Date())
    });
    expect(result.testOutcome).toBe("flaky");
    expect(result.testExcerpt).toContain("TestFlake");
    expect(result.testExcerpt).toContain("passed on the second run");
  });

  it("records repeated failures", async () => {
    const runner = patrolRunner({
      testResults: [fail("first failure"), fail("second failure")]
    });
    const result = await runPatrol({
      runner,
      sonar: sonarStub(false),
      repoPath: "/repo",
      worktreeRoot: "/worktrees",
      timeoutMs: 1000,
      clock: new FakeClock(new Date())
    });
    expect(result.testOutcome).toBe("failed");
    expect(result.testExcerpt).toContain("first failure");
    expect(result.testExcerpt).toContain("second failure");
    expect(result.sonarAvailable).toBe(false);
    expect(result.sonarIssueCount).toBeNull();
    expect(result.sonarError).toBe("offline");
  });

  it("records a failure when the patrol worktree cannot be prepared", async () => {
    const runner = patrolRunner({ fetch: fail("offline") });
    const result = await runPatrol({
      runner,
      sonar: sonarStub(true),
      repoPath: "/repo",
      worktreeRoot: "/worktrees",
      timeoutMs: 1000,
      clock: new FakeClock(new Date())
    });
    expect(result.testOutcome).toBe("failed");
    expect(result.testExcerpt).toContain("offline");
    expect(runner.requests.some((request) => request.command === "go")).toBe(false);
  });
});
