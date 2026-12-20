import { describe, expect, it } from "vitest";
import type { CommandRequest, CommandResult } from "../src/command.js";
import { createRedactor } from "../src/redact.js";
import {
  buildPrBody,
  parseExistingPr,
  parsePrUrl,
  sanitizeCommitSummary,
  readShipmentGate, shipItem
} from "../src/ship.js";
import type { SonarService } from "../src/sonar.js";
import type { BacklogItem, BuildResult, VerifyResult } from "../src/types.js";
import { fail, ok, runnerFrom } from "./helpers.js";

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

const verify: VerifyResult = {
  passed: true,
  checks: [
    { name: "gofmt", passed: true, excerpt: "" },
    { name: "go test", passed: true, excerpt: "" }
  ],
  testCount: 14,
  durationMs: 1000
};

const buildResult: BuildResult = {
  status: "succeeded",
  exitCode: 0,
  costUsd: 1.25,
  costKnown: true,
  outcomeStatus: "completed",
  exitClassification: "success",
  toolCalls: 9,
  finalText: "Implemented the amendment flow.\nCo-Authored-By: Bot <bot@example.com>",
  excerpt: "",
  durationMs: 65_000,
  requestCapReached: false,
  maxModelRequests: 250
};

function sonarStub(gate: string | null = "OK"): SonarService & { gateCalls: number[] } {
  const gateCalls: number[] = [];
  return {
    gateCalls,
    async qualityGate(prNumber: number) {
      gateCalls.push(prNumber);
      return gate;
    },
    async openIssues() {
      return { available: true, count: 0, issues: [] };
    }
  };
}

function shipRunner(overrides: {
  list?: CommandResult;
  rawDiff?: CommandResult;
  untracked?: CommandResult;
  status?: CommandResult;
  add?: CommandResult;
  commit?: CommandResult;
  push?: CommandResult;
  create?: CommandResult;
  writes?: string[];
}) {
  return runnerFrom((request: CommandRequest): CommandResult => {
    overrides.writes?.push([request.command, ...(request.args ?? [])].join(" "));
    const args = request.args ?? [];
    if (request.command === "gh" && args[0] === "pr" && args[1] === "list") {
      return overrides.list ?? ok("[]");
    }
    if (request.command === "git" && args.includes("--raw")) {
      return overrides.rawDiff ?? ok(":100644 100644 0000000 0000000 M\tmain.go\n");
    }
    if (request.command === "git" && args.includes("ls-files") && args.includes("--others")) {
      return overrides.untracked ?? ok("");
    }
    if (request.command === "git" && args.includes("status")) return overrides.status ?? ok(" M main.go\n");
    if (request.command === "git" && args.includes("add")) return overrides.add ?? ok();
    if (request.command === "git" && args.includes("commit")) return overrides.commit ?? ok();
    if (request.command === "git" && args.includes("push")) return overrides.push ?? ok();
    if (request.command === "gh" && args[0] === "pr" && args[1] === "create") {
      return overrides.create ?? ok("https://github.com/mtjikuzu/civiclevy/pull/42\n");
    }
    return fail(`unexpected ${request.command} ${args.join(" ")}`);
  });
}

async function runShip(overrides: Parameters<typeof shipRunner>[0] = {}, sonar = sonarStub()) {
  const runner = shipRunner(overrides);
  const result = await shipItem({
    runner,
    item,
    worktreePath: "/wt/r6d",
    branch: "night/r6d",
    timeoutMs: 5000,
    verify,
    buildResult,
    itemCostUsd: 1.1,
    itemCostKnown: true,
    sessionId: "sess-1",
    planSource: "agent",
    redactor: createRedactor()
  });
  return { result: await readShipmentGate(result, sonar), runner, sonar };
}

describe("ship helpers", () => {
  it("parses existing PRs and created PR URLs", () => {
    expect(parseExistingPr('[{"number":7,"url":"https://x/pull/7"}]')).toEqual({
      number: 7,
      url: "https://x/pull/7"
    });
    expect(parseExistingPr("[]")).toBeNull();
    expect(parseExistingPr("not json")).toBeUndefined();
    expect(parseExistingPr('[{"number":7}]')).toEqual({ number: 7, url: null });
    expect(parsePrUrl("https://github.com/o/r/pull/12\n")).toEqual({
      url: "https://github.com/o/r/pull/12",
      number: 12
    });
    expect(parsePrUrl("no url")).toEqual({ url: null, number: null });
  });

  it("sanitizes the commit summary and builds the PR body", () => {
    expect(sanitizeCommitSummary("hello\nCo-authored-by: X <x@y>", item)).toBe("hello");
    expect(sanitizeCommitSummary("   ", item)).toBe("Implements R6d: Amend the same profile.");
    const body = buildPrBody({
      item,
      verify,
      buildResult,
      itemCostUsd: 1.25,
      itemCostKnown: true,
      sessionId: "sess-1",
      planSource: "template"
    });
    expect(body).toContain("Item: R6d · Amend the same profile");
    expect(body).toContain("- gofmt: pass");
    expect(body).toContain("- tests: 14");
    expect(body).toContain("Cost: $1.2500");
    expect(body).toContain("Time: 65s");
    expect(body).toContain("Session: sess-1");
    expect(body).toContain("Plan source: template");
    const emptyBody = buildPrBody({
      item,
      verify: { ...verify, checks: [] },
      buildResult,
      itemCostUsd: 1.25,
      itemCostKnown: true,
      sessionId: "s",
      planSource: "agent"
    });
    expect(emptyBody).toContain("- none");
    const unknownCostBody = buildPrBody({
      item,
      verify,
      buildResult,
      itemCostUsd: 0,
      itemCostKnown: false,
      sessionId: "s",
      planSource: "agent"
    });
    expect(unknownCostBody).toContain("Cost: cost unavailable");
  });
});

describe("ship step", () => {
  it("commits, pushes, opens a PR, and records the SonarQube gate", async () => {
    const writes: string[] = [];
    const sonar = sonarStub("OK");
    const { result, runner } = await runShip({ writes }, sonar);
    expect(result).toEqual({
      shipped: true,
      existing: false,
      prUrl: "https://github.com/mtjikuzu/civiclevy/pull/42",
      prNumber: 42,
      sonarGate: "OK",
      commitCreated: true
    });
    expect(sonar.gateCalls).toEqual([42]);
    const commit = runner.requests.find((request) => (request.args ?? []).includes("commit"));
    expect(commit?.args).toEqual([
      "-C",
      "/wt/r6d",
      "commit",
      "-m",
      "R6d Amend the same profile",
      "-m",
      "Implemented the amendment flow."
    ]);
    expect((commit?.args ?? []).join(" ")).not.toContain("Co-Authored-By");
    const create = runner.requests.find((request) => request.command === "gh" && request.args?.[1] === "create");
    expect(create?.args).toContain("--base");
    expect(create?.args).toContain("main");
    expect(create?.args).toContain("night/r6d");
    expect(writes.some((entry) => entry.startsWith("git -C /wt/r6d push -u origin night/r6d"))).toBe(true);
    expect((commit?.args?.[4] ?? "").length).toBeGreaterThan(0);
  });

  it("is idempotent when the branch already has an open pull request", async () => {
    const writes: string[] = [];
    const sonar = sonarStub("ERROR");
    const { result, runner } = await runShip(
      {
        writes,
        list: ok('[{"number":7,"url":"https://github.com/mtjikuzu/civiclevy/pull/7"}]')
      },
      sonar
    );
    expect(result).toEqual({
      shipped: true,
      existing: true,
      prUrl: "https://github.com/mtjikuzu/civiclevy/pull/7",
      prNumber: 7,
      sonarGate: "ERROR",
      commitCreated: false
    });
    expect(writes).toEqual([
      "gh pr list --head night/r6d --state open --json number,url --limit 1"
    ]);
    expect(sonar.gateCalls).toEqual([7]);
  });

  it("skips commit when the worktree is clean and tolerates an unparsable PR URL", async () => {
    const { result, runner } = await runShip({ status: ok(""), create: ok("no url here") });
    expect(result.shipped).toBe(true);
    expect(result.commitCreated).toBe(false);
    expect(result.prUrl).toBeNull();
    expect(runner.requests.some((request) => (request.args ?? []).includes("commit"))).toBe(false);
  });

  it.each([
    fail("offline"), ok("not json"), ok("{}"), ok("[null]"), ok("[{}]"),
    { ...ok("[]"), timedOut: true }, { ...ok("[]"), cancelled: true }
  ])("stops before any writes if the lookup is inconclusive (%j)", async (list) => {
    const { result, runner } = await runShip({ list });
    expect(result).toMatchObject({ shipped: false, deferred: true, commitCreated: false });
    expect(result.reason).toContain("gh pr list failed");
    expect(runner.requests).toHaveLength(1);
  });

  it("handles an existing PR without a number", async () => {
    const { result, sonar } = await runShip({
      list: ok('[{"url":"https://x/pull/1"}]')
    });
    expect(result.existing).toBe(true);
    expect(result.prNumber).toBeNull();
    expect(result.sonarGate).toBeNull();
    expect(sonar.gateCalls).toEqual([]);
  });

  it("refuses to commit or push when the diff adds only gitlinks or .worktrees paths", async () => {
    const writes: string[] = [];
    const { result } = await runShip({
      writes,
      rawDiff: ok(":000000 160000 0000000 abc123 A\t.worktrees/r10b-enforce-expiry\n")
    });
    expect(result.shipped).toBe(false);
    expect(result.reason).toContain("not shippable");
    expect(result.reason).toContain("gitlink");
    expect(writes.some((entry) => entry.includes("commit") || entry.includes("push"))).toBe(false);
    expect(writes.some((entry) => entry.includes("pr create"))).toBe(false);
  });

  it("refuses to commit when the worktree has no changes", async () => {
    const writes: string[] = [];
    const { result } = await runShip({ writes, rawDiff: ok(""), untracked: ok("") });
    expect(result.shipped).toBe(false);
    expect(result.reason).toBe("build produced no changes");
    expect(writes.some((entry) => entry.includes("commit") || entry.includes("push"))).toBe(false);
  });

  it("reports failures at status, add, commit, push and pr create without claiming shipped", async () => {
    const scenarios: { overrides: Parameters<typeof shipRunner>[0]; needle: string }[] = [
      { overrides: { status: fail("status broke") }, needle: "git status failed" },
      { overrides: { add: fail("add broke") }, needle: "git add failed" },
      { overrides: { commit: fail("commit broke") }, needle: "git commit failed" },
      { overrides: { push: fail("push broke") }, needle: "git push failed" },
      { overrides: { create: fail("create broke") }, needle: "gh pr create failed" }
    ];
    for (const scenario of scenarios) {
      const { result } = await runShip(scenario.overrides);
      expect(result.shipped).toBe(false);
      expect(result.reason).toContain(scenario.needle);
      expect(result.prUrl).toBeNull();
    }
  });
});
