import { describe, expect, it } from "vitest";
import { runDryRun } from "../src/dry-run.js";
import type { CrewConfig } from "../src/types.js";
import { readFixture } from "./helpers.js";

const config: CrewConfig = {
  productRepo: "/product/repo",
  worktreeRoot: "~/night/worktrees",
  sharedInfrastructure: [],
  hotPaths: [],
  itemPaths: {},
  completedItems: ["R5a", "R5b", "R6a", "R6b", "R6c", "R4b"],
  models: { plan: "deepseek-v4-flash", report: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com" },
  budgets: { nightlyUsd: 6, planRunUsd: 0.25, reportRunUsd: 0.25 },
  timeouts: { tirionSeconds: 2700, commandSeconds: 1800 },
  patrolIntervalMinutes: 10,
  defaultHours: 0.01,
  maxItemFailures: 2,
  tirionMaxModelRequests: 250
};

async function fixtureReader(path: string): Promise<string> {
  if (path.startsWith("/product/repo/")) throw new Error("missing product file");
  return path.includes("roadmap") ? readFixture("roadmap-excerpt.md") : readFixture("build-pack-excerpt.md");
}

describe("dry run", () => {
  it("picks R6d, prints the deterministic task and makes no model call", async () => {
    const printed: string[] = [];
    const result = await runDryRun({
      config,
      productRepo: config.productRepo,
      fallbackDir: "/workspace/.ref/product",
      home: "/home/night",
      readFileImpl: fixtureReader,
      print: (text) => printed.push(text)
    });
    expect(result.item.id).toBe("R6d");
    expect(result.branch).toBe("night/r6d");
    expect(result.worktreePath).toBe("/home/night/night/worktrees/r6d");
    expect(result.task).toContain("## Task: build backlog R6d (Amend the same profile)");
    const output = printed.join("\n");
    expect(output).toContain("Dry run: picked R6d · Amend the same profile");
    expect(output).toContain("Branch: night/r6d");
    expect(output).toContain("Model call: skipped (deterministic template)");
    expect(output).toContain("---");
  });

  it("honours shipped ledger entries when picking", async () => {
    const printed: string[] = [];
    const result = await runDryRun({
      config,
      productRepo: config.productRepo,
      fallbackDir: "/fallback",
      readFileImpl: fixtureReader,
      ledger: {
        shipped: {
          R6d: {
            item: "R6d",
            prUrl: null,
            branch: "night/r6d",
            night: "2025-05-01",
            prNumber: null,
            testCount: 0,
            costUsd: 0,
            sonarGate: null
          }
        },
        shippedOrder: ["R6d"],
        failures: {},
        lastFailureReason: {},
        blocked: {}
      },
      print: (text) => printed.push(text)
    });
    expect(result.item.id).toBe("R7a");
  });

  it("throws when no item is pickable", async () => {
    await expect(
      runDryRun({
        config: {
          ...config,
          completedItems: ["R5b", "R6a", "R6b", "R6c", "R6d", "R7a", "E0", "E1", "E2", "E3", "E12"]
        },
        productRepo: config.productRepo,
        fallbackDir: "/fallback",
        readFileImpl: fixtureReader,
        print: () => undefined
      })
    ).rejects.toThrow("No pickable backlog item");
  });
});

it("simulates an offline night when a clean checkout has no product specs", async () => {
  const printed: string[] = [];
  const result = await runDryRun({
    config, productRepo: "/missing/product", fallbackDir: "/missing/specs", print: (line) => printed.push(line)
  });
  expect(result.workflow.threadId).toMatch(/^night-shift\/\d{4}-\d{2}-\d{2}$/);
  expect(result.workflow.checkpoints).toBe(2);
  expect(printed.join("\n")).toContain("1 simulated shipment");
  expect(printed.join("\n")).toContain("$0.0000 spent");
});

it("surfaces a broken injected spec reader", async () => {
  await expect(runDryRun({
    config, productRepo: "/missing/product", fallbackDir: "/missing/specs",
    readFileImpl: async () => { throw new Error("cannot read"); }
  })).rejects.toThrow("cannot read");
});
