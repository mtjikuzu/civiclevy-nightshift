import { describe, expect, it } from "vitest";
import type { CommandRequest, CommandResult } from "../src/command.js";
import {
  buildPostShipFixPrompt,
  evaluatePrChecks,
  parsePrChecks,
  parseStatusCheckRollup,
  waitForPrGate,
  type PrCheck,
  type PrGateState
} from "../src/post-ship.js";
import type { SonarService } from "../src/sonar.js";
import type { BacklogItem } from "../src/types.js";
import { FakeClock, FakeSleeper, fail, ok, runnerFrom } from "./helpers.js";

const item: BacklogItem = {
  id: "R6d",
  title: "Amend the same profile",
  source: "build-pack",
  estimateMinutes: 35,
  dependencies: ["R6c"],
  description: "desc",
  cases: [],
  order: 0
};

function check(partial: Partial<PrCheck>): PrCheck {
  return { name: "ci", state: "SUCCESS", bucket: "pass", description: "", link: "", ...partial };
}

function greenCheckOutput(): CommandResult {
  return ok(
    JSON.stringify({
      statusCheckRollup: [
        { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS", title: "", detailsUrl: "" }
      ]
    })
  );
}

function redCheckOutput(): CommandResult {
  return ok(
    JSON.stringify({
      statusCheckRollup: [
        {
          __typename: "CheckRun",
          name: "ci",
          status: "COMPLETED",
          conclusion: "FAILURE",
          title: "tests failed",
          detailsUrl: "https://ci/1"
        },
        { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS", title: "", detailsUrl: "" }
      ]
    })
  );
}

function sonarStub(overrides: Partial<SonarService> = {}): SonarService {
  return {
    async qualityGate() {
      return "OK";
    },
    async openIssues() {
      return { available: true, count: 0, issues: [] };
    },
    ...overrides
  };
}

describe("post-ship check parsing", () => {
  it("parses gh pr checks JSON defensively", () => {
    expect(parsePrChecks("not json")).toBeNull();
    expect(parsePrChecks('{"a":1}')).toBeNull();
    expect(parsePrChecks("null")).toBeNull();
    expect(parsePrChecks("[]")).toEqual([]);
    expect(parsePrChecks('[null, {"name":"ci","state":"FAILURE","bucket":"fail","description":"bad","link":"https://x"}]')).toEqual([
      { name: "ci", state: "FAILURE", bucket: "fail", description: "bad", link: "https://x" }
    ]);
    expect(parsePrChecks('[{"name":"ci","state":5,"bucket":null}]')).toEqual([
      { name: "ci", state: "", bucket: "", description: "", link: "" }
    ]);
  });

  it("parses statusCheckRollup check runs and status contexts", () => {
    expect(parseStatusCheckRollup("not json")).toBeNull();
    expect(parseStatusCheckRollup('{"statusCheckRollup":[]}')).toEqual([]);
    expect(parseStatusCheckRollup('{"other":1}')).toBeNull();
    const parsed = parseStatusCheckRollup(
      JSON.stringify({
        statusCheckRollup: [
          {
            __typename: "CheckRun",
            name: "CI",
            status: "IN_PROGRESS",
            conclusion: null,
            title: "running",
            detailsUrl: "https://ci/run"
          },
          {
            __typename: "StatusContext",
            context: "SonarCloud Code Analysis",
            state: "SUCCESS",
            description: "Quality Gate passed",
            targetUrl: "https://sonar/1"
          }
        ]
      })
    );
    expect(parsed).toEqual([
      {
        name: "CI",
        state: "IN_PROGRESS",
        bucket: "",
        description: "running",
        link: "https://ci/run"
      },
      {
        name: "SonarCloud Code Analysis",
        state: "SUCCESS",
        bucket: "",
        description: "Quality Gate passed",
        link: "https://sonar/1"
      }
    ]);
  });

  it("evaluates pass, fail, cancel and pending states", () => {
    expect(evaluatePrChecks([])).toEqual({ status: "pending", failed: [], pending: [] });
    expect(evaluatePrChecks([check({ bucket: "pass" }), check({ bucket: "skipping" })])).toEqual({
      status: "green",
      failed: [],
      pending: []
    });
    expect(
      evaluatePrChecks([
        check({ name: "a", state: "SUCCESS", bucket: "" }),
        check({ name: "b", state: "NEUTRAL", bucket: "unknown" }),
        check({ name: "c", state: "SKIPPED", bucket: "unknown" })
      ]).status
    ).toBe("green");
    const red = evaluatePrChecks([
      check({ name: "a", state: "FAILURE", bucket: "fail" }),
      check({ name: "b", state: "CANCELLED", bucket: "cancel" }),
      check({ name: "c", state: "ERROR", bucket: "weird" }),
      check({ name: "d", state: "TIMED_OUT", bucket: "weird" }),
      check({ name: "e", state: "ACTION_REQUIRED", bucket: "weird" }),
      check({ name: "e2", state: "STARTUP_FAILURE", bucket: "weird" }),
      check({ name: "f", state: "PENDING", bucket: "pending" })
    ]);
    expect(red.status).toBe("red");
    expect(red.failed.map((entry) => entry.name)).toEqual(["a", "b", "c", "d", "e", "e2"]);
    expect(red.pending.map((entry) => entry.name)).toEqual(["f"]);
    expect(evaluatePrChecks([check({ state: "IN_PROGRESS", bucket: "" })]).status).toBe("pending");
  });
});

describe("waiting for the post-ship gate", () => {
  it("returns immediately when CI checks and the Sonar gate are green", async () => {
    const clock = new FakeClock(new Date("2026-01-01T10:00:00.000Z"));
    const sleeper = new FakeSleeper(clock);
    const runner = runnerFrom((request: CommandRequest) => {
      expect(request.command).toBe("gh");
      expect(request.args).toEqual(["pr", "view", "42", "--json", "statusCheckRollup"]);
      return greenCheckOutput();
    });
    const state = await waitForPrGate({
      runner,
      sonar: sonarStub(),
      prNumber: 42,
      worktreePath: "/wt/r6d",
      commandTimeoutMs: 1000,
      clock,
      sleeper
    });
    expect(state).toMatchObject({ ciStatus: "green", sonarGate: "OK", timedOut: false });
    expect(sleeper.sleeps).toEqual([]);
  });

  it("polls pending checks until they settle", async () => {
    const clock = new FakeClock(new Date("2026-01-01T10:00:00.000Z"));
    const sleeper = new FakeSleeper(clock);
    let calls = 0;
    const runner = runnerFrom(() => {
      calls += 1;
      if (calls === 1) {
        return ok(JSON.stringify([{ name: "ci", state: "IN_PROGRESS", bucket: "pending" }]));
      }
      return greenCheckOutput();
    });
    const state = await waitForPrGate({
      runner,
      sonar: sonarStub(),
      prNumber: 42,
      worktreePath: "/wt/r6d",
      timeoutMs: 5_000,
      pollIntervalMs: 1_000,
      commandTimeoutMs: 1000,
      clock,
      sleeper
    });
    expect(state.ciStatus).toBe("green");
    expect(calls).toBe(2);
    expect(sleeper.sleeps).toEqual([1_000]);
  });

  it("returns red details with failing gate conditions and PR issues", async () => {
    const clock = new FakeClock(new Date("2026-01-01T10:00:00.000Z"));
    const sleeper = new FakeSleeper(clock);
    const runner = runnerFrom(() => redCheckOutput());
    const sonar = sonarStub({
      async qualityGate() {
        return "ERROR";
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
            },
            { metricKey: "bugs", status: "OK", actualValue: "0", comparator: null, errorThreshold: null }
          ]
        };
      },
      async pullRequestIssues() {
        return {
          available: true,
          count: 1,
          issues: [{ key: "sonar-key", message: "Fix duplication", severity: "MAJOR" }]
        };
      }
    });
    const state = await waitForPrGate({
      runner,
      sonar,
      prNumber: 42,
      worktreePath: "/wt/r6d",
      commandTimeoutMs: 1000,
      clock,
      sleeper
    });
    expect(state.ciStatus).toBe("red");
    expect(sleeper.sleeps).toEqual([]);
    expect(state.timedOut).toBe(false);
    expect(state.failedChecks.map((entry) => entry.name)).toEqual(["ci"]);
    expect(state.sonarGate).toBe("ERROR");
    expect(state.failingConditions).toHaveLength(1);
    expect(state.failingConditions[0]?.metricKey).toBe("new_coverage");
    expect(state.sonarIssues[0]?.key).toBe("sonar-key");
  });

  it("falls back to open issues and tolerates Sonar detail errors", async () => {
    const clock = new FakeClock(new Date("2026-01-01T10:00:00.000Z"));
    const sleeper = new FakeSleeper(clock);
    const runner = runnerFrom(() => redCheckOutput());
    const sonar = sonarStub({
      async qualityGate() {
        return "ERROR";
      },
      async qualityGateDetails() {
        throw new Error("details unavailable");
      },
      async openIssues() {
        return {
          available: true,
          count: 1,
          issues: [{ key: "open-issue", message: "Open issue", severity: "MINOR" }]
        };
      }
    });
    const state = await waitForPrGate({
      runner,
      sonar,
      prNumber: 42,
      worktreePath: "/wt/r6d",
      commandTimeoutMs: 1000,
      clock,
      sleeper
    });
    expect(state.failingConditions).toEqual([]);
    expect(state.sonarIssues[0]?.key).toBe("open-issue");
  });

  it("bounds waiting and reports a pending timeout", async () => {
    const clock = new FakeClock(new Date("2026-01-01T10:00:00.000Z"));
    const sleeper = new FakeSleeper(clock);
    const runner = runnerFrom(() => fail("gh unavailable"));
    const sonar = sonarStub({
      async qualityGate() {
        return null;
      }
    });
    const state: PrGateState = await waitForPrGate({
      runner,
      sonar,
      prNumber: 42,
      worktreePath: "/wt/r6d",
      timeoutMs: 2_000,
      pollIntervalMs: 1_000,
      commandTimeoutMs: 1000,
      clock,
      sleeper
    });
    expect(state.ciStatus).toBe("pending");
    expect(state.sonarGate).toBeNull();
    expect(state.timedOut).toBe(true);
    expect(sleeper.sleeps).toEqual([1_000, 1_000]);
  });

  it("returns red state at timeout when the gate never settles", async () => {
    const clock = new FakeClock(new Date("2026-01-01T10:00:00.000Z"));
    const sleeper = new FakeSleeper(clock);
    const runner = runnerFrom(() => redCheckOutput());
    const sonar = sonarStub({
      async qualityGate() {
        return null;
      },
      async pullRequestIssues() {
        return { available: true, count: 0, issues: [] };
      }
    });
    const state = await waitForPrGate({
      runner,
      sonar,
      prNumber: 42,
      worktreePath: "/wt/r6d",
      timeoutMs: 500,
      pollIntervalMs: 500,
      commandTimeoutMs: 1000,
      clock,
      sleeper
    });
    expect(state.ciStatus).toBe("red");
    expect(state.timedOut).toBe(true);
  });
});

describe("post-ship fix prompt", () => {
  it("includes failing checks, gate conditions and PR issues with fix instructions", () => {
    const prompt = buildPostShipFixPrompt({
      item,
      prNumber: 42,
      round: 1,
      ciStatus: "red",
      failedChecks: [
        check({
          name: "ci",
          state: "FAILURE",
          bucket: "fail",
          description: "tests failed",
          link: "https://ci/1"
        })
      ],
      sonarGate: "ERROR",
      failingConditions: [
        {
          metricKey: "new_coverage",
          status: "ERROR",
          actualValue: "70",
          comparator: "LT",
          errorThreshold: "80"
        },
        {
          metricKey: "complexity",
          status: "ERROR",
          actualValue: "20",
          comparator: null,
          errorThreshold: "15"
        }
      ],
      sonarIssues: [
        { key: "k1", message: "Fix duplication", severity: "MAJOR" },
        { key: "", message: "Complex function", severity: "MINOR" }
      ]
    });
    expect(prompt).toContain("Pull request #42 for backlog R6d (Amend the same profile)");
    expect(prompt).toContain("This is fix round 1");
    expect(prompt).toContain("- ci: FAILURE — tests failed — https://ci/1");
    expect(prompt).toContain("- new_coverage: ERROR (actual 70 LT threshold 80)");
    expect(prompt).toContain("- complexity: ERROR (actual 20, threshold 15)");
    expect(prompt).toContain("- [MAJOR] Fix duplication (k1)");
    expect(prompt).toContain("- [MINOR] Complex function");
    expect(prompt).toContain("Never change the quality gate, SonarQube settings or project configuration");
    expect(prompt).toContain("never mark issues as won't-fix");
    expect(prompt).toContain("coverage, duplication and complexity");
    expect(prompt).toContain("Do not commit, push, or change branches");
  });

  it("states when no check, condition or issue details are available", () => {
    const prompt = buildPostShipFixPrompt({
      item,
      prNumber: 7,
      round: 2,
      ciStatus: "pending",
      failedChecks: [],
      sonarGate: null,
      failingConditions: [],
      sonarIssues: []
    });
    expect(prompt).toContain("(no failing CI checks reported)");
    expect(prompt).toContain("no failing quality gate conditions reported; gate status: unavailable");
    expect(prompt).toContain("(no open SonarQube issues reported on the pull request)");
    expect(prompt).toContain("This is fix round 2");
  });
});
