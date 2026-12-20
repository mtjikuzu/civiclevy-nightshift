import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COST_UNAVAILABLE_REASON,
  FALLBACK_SUMMARY,
  acceptAgentSummary,
  buildReportData,
  escapeHtml,
  renderReportHtml,
  renderReportMarkdown,
  runReportSummary,
  writeReportFiles
} from "../src/report.js";
import type { CrewConfig, NightEvent } from "../src/types.js";
import { scriptedBudgetModel, withTempDir } from "./helpers.js";

const config: CrewConfig = {
  productRepo: "/product",
  worktreeRoot: "/wt",
  sharedInfrastructure: [],
  hotPaths: [],
  itemPaths: {},
  completedItems: [],
  models: { plan: "deepseek-v4-flash", report: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com" },
  budgets: { nightlyUsd: 6, planRunUsd: 0.25, reportRunUsd: 0.25 },
  timeouts: { tirionSeconds: 2700, commandSeconds: 1800 },
  patrolIntervalMinutes: 10,
  defaultHours: 8,
  maxItemFailures: 2,
  tirionMaxModelRequests: 250
};

const events: NightEvent[] = [
  { ts: "2025-05-01T22:00:01Z", step: "plan", item: "R6d", outcome: "agent", costUsd: 0.1, durationMs: 1000 },
  { ts: "2025-05-01T22:00:02Z", step: "build", item: "R6d", outcome: "succeeded", costUsd: 1, durationMs: 2000 },
  {
    ts: "2025-05-01T22:00:03Z",
    step: "verify",
    item: "R6d",
    outcome: "passed",
    testCount: 12,
    durationMs: 3000
  },
  { ts: "2025-05-01T22:00:04Z", step: "gate", item: "R7a", outcome: "failed", reason: "gofmt <script>alert(1)</script>" },
  { ts: "2025-05-01T22:00:05Z", step: "pick", item: "R7a", outcome: "blocked", reason: "failed twice" },
  {
    ts: "2025-05-01T22:00:06Z",
    step: "ship",
    item: "R6d",
    outcome: "shipped",
    prUrl: "https://github.com/mtjikuzu/civiclevy/pull/12",
    prNumber: 12,
    testCount: 12,
    itemCostUsd: 1.1,
    sonarGate: "ERROR"
  },
  { ts: "2025-05-01T22:00:07Z", step: "heartbeat", item: "R6d", outcome: "ok", spendUsd: 1.1 },
  {
    ts: "2025-05-01T22:00:08Z",
    step: "patrol",
    item: null,
    outcome: "heartbeat",
    testOutcome: "flaky",
    testExcerpt: "TestFlake failed once",
    sonarIssues: 4,
    spendUsd: 1.1
  },
  { ts: "2025-05-01T22:00:09Z", step: "report", item: null, outcome: "agent", costUsd: 0.05 }
];

describe("report data from the saved log", () => {
  it("derives every number and section from log events", () => {
    const data = buildReportData(events, "2025-05-01");
    expect(data.night).toBe("2025-05-01");
    expect(data.firstProblem).toContain("gate R7a failed: gofmt <script>");
    expect(data.shipped).toEqual([
      {
        itemId: "R6d",
        prUrl: "https://github.com/mtjikuzu/civiclevy/pull/12",
        prNumber: 12,
        testCount: 12,
        costUsd: 1.1,
        costKnown: true,
        timeSeconds: 6,
        sonarGate: "ERROR"
      }
    ]);
    expect(data.rolledBack).toEqual([{ itemId: "R7a", reason: "gofmt <script>alert(1)</script>" }]);
    expect(data.blocked).toEqual([{ itemId: "R7a", reason: "failed twice" }]);
    expect(data.costPerItem).toEqual([{ itemId: "R6d", costUsd: 1.1, costKnown: true }]);
    expect(data.costUnavailable).toEqual([]);
    expect(data.totalCostUsd).toBe(1.15);
    expect(data.timePerItem).toEqual([{ itemId: "R6d", seconds: 6 }]);
    expect(data.patrolFindings).toHaveLength(1);
    expect(data.patrolFindings[0]?.testOutcome).toBe("flaky");
    expect(data.testCount).toBe(12);
    expect(data.eventsCount).toBe(events.length);
    expect(data.heartbeatCount).toBe(2);
    expect(data.needsYou).toEqual([
      "Review and merge R6d: https://github.com/mtjikuzu/civiclevy/pull/12",
      "SonarQube gate for R6d is ERROR",
      "Item R7a failed verification; branch left unpushed (gofmt <script>alert(1)</script>)",
      "Item R7a is blocked: failed twice",
      "Patrol found flaky tests on origin/main: TestFlake failed once",
      "SonarQube reports 4 open issue(s) on main"
    ]);
  });

  it("handles an empty log and clean nights", () => {
    const empty = buildReportData([], "2025-05-02");
    expect(empty.firstProblem).toBe("No problems were logged.");
    expect(empty.shipped).toEqual([]);
    expect(empty.totalCostUsd).toBe(0);
    expect(empty.needsYou).toEqual([]);

    const clean = buildReportData(
      [
        {
          ts: "t",
          step: "ship",
          item: "R6d",
          outcome: "shipped",
          prUrl: null,
          sonarGate: "OK",
          testCount: 1
        }
      ],
      "2025-05-03"
    );
    expect(clean.needsYou).toEqual(["Review and merge R6d: pull request created (no URL parsed)"]);
    expect(clean.shipped[0]?.sonarGate).toBe("OK");
  });

  it("shows cost unavailable in what went wrong and the cost table when Tirion cost is unknown", () => {
    const unknownEvents: NightEvent[] = [
      { ts: "t1", step: "plan", item: "R6d", outcome: "agent", costUsd: 0.1 },
      { ts: "t2", step: "build", item: "R6d", outcome: "timed_out", costKnown: false },
      {
        ts: "t3",
        step: "ship",
        item: "R6d",
        outcome: "shipped",
        prUrl: "https://x/pull/1",
        sonarGate: "OK",
        testCount: 3,
        itemCostKnown: false
      }
    ];
    const data = buildReportData(unknownEvents, "2025-05-04");
    expect(data.costUnavailable).toEqual([
      { itemId: "R6d", reason: COST_UNAVAILABLE_REASON }
    ]);
    expect(data.shipped[0]).toMatchObject({ itemId: "R6d", costKnown: false, costUsd: 0.1 });
    expect(data.costPerItem).toEqual([{ itemId: "R6d", costUsd: 0.1, costKnown: false }]);
    expect(data.needsYou).toContain(`Cost unavailable for R6d: ${COST_UNAVAILABLE_REASON}`);

    const markdown = renderReportMarkdown(data, null);
    expect(markdown).toContain(`- R6d: cost unavailable (${COST_UNAVAILABLE_REASON})`);
    expect(markdown).toContain("| R6d | cost unavailable |");
    expect(markdown).not.toContain("| R6d | $0.0000 |");
    expect(markdown).toContain("cost: cost unavailable");
    const firstLine = markdown.indexOf("cost unavailable");
    expect(firstLine).toBeGreaterThan(markdown.indexOf("## What went wrong first"));
    expect(firstLine).toBeLessThan(markdown.indexOf("## Items shipped"));

    const html = renderReportHtml(data, null);
    expect(html).toContain(`<li>R6d: cost unavailable (${COST_UNAVAILABLE_REASON})</li>`);
    expect(html).toContain("cost: cost unavailable");
    expect(html).not.toContain("$0.0000");
  });

  it("normalizes patrol timestamps to CAT and reports post-ship fix rounds and final gates", () => {
    const postShipEvents: NightEvent[] = [
      ...events,
      {
        ts: "2025-05-01T22:10:00.000+02:00",
        step: "ship",
        item: "R6d",
        outcome: "fix_round",
        round: 1,
        trigger: "ci_and_sonar",
        result: "pushed",
        pushed: true,
        costUsd: 0.42,
        failedChecks: [
          { name: "ci", state: "FAILURE", bucket: "fail", description: "tests failed" },
          { name: "lint", bucket: "fail" },
          { state: "FAILURE" },
          "ignored"
        ]
      },
      {
        ts: "2025-05-01T22:11:00.000+02:00",
        step: "ship",
        item: "R6d",
        outcome: "final_gate",
        prNumber: 12,
        ciStatus: "red",
        sonarGate: "ERROR",
        rounds: 1,
        timedOut: false,
        failedChecks: [{ name: "ci", state: "FAILURE", bucket: "fail" }]
      },
      {
        ts: "2025-05-01T22:12:00.000+02:00",
        step: "ship",
        item: "R6d",
        outcome: "final_gate",
        prNumber: 12,
        ciStatus: "pending",
        rounds: 0,
        timedOut: true,
        failedChecks: "not-an-array"
      }
    ];
    const data = buildReportData(postShipEvents, "2025-05-01");
    expect(data.patrolFindings[0]?.ts).toBe("2025-05-02T00:00:08.000+02:00");
    expect(data.fixRounds).toEqual([
      {
        itemId: "R6d",
        round: 1,
        trigger: "ci_and_sonar",
        result: "pushed",
        pushed: true,
        costUsd: 0.42,
        failedChecks: "ci: FAILURE (tests failed), lint: fail, check: FAILURE"
      }
    ]);
    expect(data.finalGates).toEqual([
      {
        itemId: "R6d",
        sonarGate: "ERROR",
        ciStatus: "red",
        rounds: 1,
        timedOut: false,
        failedChecks: "ci: FAILURE"
      },
      {
        itemId: "R6d",
        sonarGate: null,
        ciStatus: "pending",
        rounds: 0,
        timedOut: true,
        failedChecks: ""
      }
    ]);
    expect(data.needsYou).toContain("CI checks for R6d are still red after 1 fix round(s): ci: FAILURE");
    expect(data.needsYou).toContain("Post-ship checks for R6d timed out while pending");

    const markdown = renderReportMarkdown(data, null);
    expect(markdown).toContain("## Post-ship checks");
    expect(markdown).toContain(
      "- R6d fix round 1: ci_and_sonar -> pushed — cost: $0.4200 — failing checks: ci: FAILURE (tests failed), lint: fail, check: FAILURE"
    );
    expect(markdown).toContain(
      "- R6d final gate: CI red; SonarQube ERROR; fix rounds 1 — failing checks: ci: FAILURE"
    );
    expect(markdown).toContain("R6d final gate: CI pending; SonarQube unavailable; fix rounds 0 (timed out)");
    expect(markdown).toContain("2025-05-02T00:00:08.000+02:00");
    expect(markdown).not.toContain("2025-05-01T22:00:08Z");

    const html = renderReportHtml(data, null);
    expect(html).toContain("<h2>Post-ship checks</h2>");
    expect(html).toContain("R6d fix round 1: ci_and_sonar &rarr; pushed — cost: $0.4200");
    expect(html).toContain("R6d final gate: CI red; SonarQube ERROR; fix rounds 1");
  });

  it("lists request-cap stops under what went wrong", () => {
    const capEvents: NightEvent[] = [
      {
        ts: "t1",
        step: "build",
        item: "R6d",
        outcome: "request_cap",
        maxModelRequests: 250,
        count: 250,
        costUsd: 0.5
      },
      {
        ts: "t2",
        step: "gate",
        item: "R6d",
        outcome: "failed",
        reason: "stopped at the 250-request limit"
      },
      { ts: "t3", step: "build", item: "R7a", outcome: "request_cap", count: 10 },
      { ts: "t4", step: "build", item: "R8a", outcome: "request_cap" }
    ];
    const data = buildReportData(capEvents, "2025-05-05");
    expect(data.requestCaps).toEqual([
      { itemId: "R6d", count: 250 },
      { itemId: "R7a", count: 10 },
      { itemId: "R8a", count: 0 }
    ]);
    expect(data.firstProblem).toContain("request_cap");
    expect(data.needsYou).toContain("Item R6d stopped at the 250-request limit");

    const markdown = renderReportMarkdown(data, null);
    const line = "- R6d: stopped at the 250-request limit";
    expect(markdown).toContain(line);
    expect(markdown.indexOf(line)).toBeGreaterThan(markdown.indexOf("## What went wrong first"));
    expect(markdown.indexOf(line)).toBeLessThan(markdown.indexOf("## Items shipped"));
    expect(markdown).toContain("- R7a: stopped at the 10-request limit");
    expect(markdown).toContain("- R8a: stopped at the 0-request limit");

    const html = renderReportHtml(data, null);
    expect(html).toContain("<li>R6d: stopped at the 250-request limit</li>");
    expect(html).toContain("<li>R7a: stopped at the 10-request limit</li>");
  });

  it("renders matching markdown and escaped HTML", () => {
    const data = buildReportData(events, "2025-05-01");
    const markdown = renderReportMarkdown(data, "A calm summary.");
    expect(markdown).toContain("# CivicLevy night report — 2025-05-01");
    expect(markdown).toContain("> A calm summary.");
    expect(markdown).toContain("## What went wrong first");
    expect(markdown).toContain("## Items shipped");
    expect(markdown).toContain("## Items rolled back");
    expect(markdown).toContain("| R6d | $1.1000 |");
    expect(markdown).toContain("Total: $1.1500");
    expect(markdown).toContain("| R6d | 6 |");
    expect(markdown).toContain("## Patrol findings");
    expect(markdown).toContain("## Needs you");
    expect(markdown).toContain("Tests total: 12 · events: 9 · heartbeats: 2");

    const fallbackMarkdown = renderReportMarkdown(buildReportData([], "2025-05-02"), null);
    expect(fallbackMarkdown).toContain(FALLBACK_SUMMARY);
    expect(fallbackMarkdown).toContain("None.");

    const html = renderReportHtml(data, "A calm summary.");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("A calm summary.");
    expect(html).toContain("https://github.com/mtjikuzu/civiclevy/pull/12");
    expect(html).toContain("Total: $1.1500");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(escapeHtml(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&#39;");

    const emptyHtml = renderReportHtml(buildReportData([], "2025-05-02"), null);
    expect(emptyHtml).toContain("None.");
    expect(emptyHtml).toContain(FALLBACK_SUMMARY);
  });

  it("accepts only numeral-free agent summaries", () => {
    expect(acceptAgentSummary("  A calm   night with no failures.  ")).toBe("A calm night with no failures.");
    expect(acceptAgentSummary("")).toBeNull();
    expect(acceptAgentSummary("   ")).toBeNull();
    expect(acceptAgentSummary("Shipped 2 items")).toBeNull();
    expect(acceptAgentSummary("Cost was $1")).toBeNull();
  });

  it("writes report.md and report.html into the night directory", async () => {
    await withTempDir(async (dir) => {
      const written = await writeReportFiles({
        reportDir: join(dir, "runs", "2025-05-01"),
        night: "2025-05-01",
        events,
        summary: "A calm summary."
      });
      expect(written.data.totalCostUsd).toBe(1.15);
      expect(await readFile(written.mdPath, "utf8")).toBe(written.markdown);
      expect(await readFile(written.htmlPath, "utf8")).toBe(written.html);

      const custom: { path: string; content: string }[] = [];
      const customWritten = await writeReportFiles({
        reportDir: dir,
        night: "2025-05-01",
        events: [],
        summary: null,
        writeFileImpl: async (path, content) => {
          custom.push({ path, content });
        }
      });
      expect(custom.map((entry) => entry.path)).toEqual([customWritten.mdPath, customWritten.htmlPath]);
    });
  });
});

describe("report agent", () => {
  it("falls back deterministically without a key", async () => {
    const result = await runReportSummary({
      events,
      night: "2025-05-01",
      config,
      env: {}
    });
    expect(result).toEqual({
      summary: null,
      source: "template",
      costUsd: 0,
      note: "DEEPSEEK_API_KEY is not set"
    });
  });

  it("uses a numeral-free agent summary and records the cost", async () => {
    const provider = scriptedBudgetModel([{ content: "ignored" }]);
    const result = await runReportSummary({
      events,
      night: "2025-05-01",
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      providerFactory: () => provider,
      agentRunner: async (input) => {
        expect(input.instructions).toContain("Do not include any numerals");
        expect(input.input).toContain('"shipped":["R6d"]');
        expect(input.maxRunUsd).toBe(0.25);
        return { content: "A calm night with one shipped item.", costUsd: 0.03 };
      }
    });
    expect(result).toEqual({
      summary: "A calm night with one shipped item.",
      source: "agent",
      costUsd: 0.03
    });
  });

  it("rejects a summary that contains digits but still reports its cost", async () => {
    const result = await runReportSummary({
      events,
      night: "2025-05-01",
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => ({ content: "Shipped 3 items and spent $2", costUsd: 0.04 })
    });
    expect(result).toEqual({
      summary: null,
      source: "template",
      costUsd: 0.04,
      note: "report agent summary rejected"
    });

    const empty = await runReportSummary({
      events,
      night: "2025-05-01",
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => ({ content: "  ", costUsd: 0.01 })
    });
    expect(empty.summary).toBeNull();
    expect(empty.note).toBe("report agent summary rejected");
  });

  it("runs through Omega runAgent with a scripted model and falls back on errors", async () => {
    const provider = scriptedBudgetModel([
      { content: "Quiet night with no incidents.", usage: { inputTokens: 100, outputTokens: 20 } }
    ]);
    const result = await runReportSummary({
      events,
      night: "2025-05-01",
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      providerFactory: () => provider
    });
    expect(result.source).toBe("agent");
    expect(result.summary).toBe("Quiet night with no incidents.");
    expect(result.costUsd).toBeGreaterThan(0);
    expect(provider.calls).toBe(1);

    const failed = await runReportSummary({
      events,
      night: "2025-05-01",
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => {
        throw new Error("model offline");
      }
    });
    expect(failed).toEqual({
      summary: null,
      source: "template",
      costUsd: 0,
      note: "report agent unavailable: model offline"
    });

    const stringThrown = await runReportSummary({
      events,
      night: "2025-05-01",
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => {
        throw "plain error";
      }
    });
    expect(stringThrown.note).toContain("plain error");
  });
});
