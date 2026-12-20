import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, expandHome, loadConfig, parseConfig } from "../src/config.js";
import { withTempDir } from "./helpers.js";

describe("config", () => {
  it("parses defaults for an empty object", () => {
    const config = parseConfig({});
    expect(config.productRepo).toBe(DEFAULT_CONFIG.productRepo);
    expect(config.worktreeRoot).toBe("~/night/worktrees");
    expect(config.completedItems).toEqual([]);
    expect(config.models.plan).toBe("deepseek-v4-flash");
    expect(config.models.baseUrl).toBe("https://api.deepseek.com");
    expect(config.budgets.nightlyUsd).toBe(6);
    expect(config.patrolIntervalMinutes).toBe(10);
    expect(config.maxItemFailures).toBe(2);
    expect(config.tirionMaxModelRequests).toBe(250);
  });

  it("parses full overrides and copies the completed list", () => {
    const completed = ["R1a", "R6c"];
    const config = parseConfig({
      productRepo: "/p",
      worktreeRoot: "/w",
      completedItems: completed,
      models: { plan: "m1", report: "m2", baseUrl: "https://x" },
      budgets: { nightlyUsd: 1, planRunUsd: 2, reportRunUsd: 3 },
      timeouts: { tirionSeconds: 4, commandSeconds: 5 },
      patrolIntervalMinutes: 6,
      defaultHours: 7,
      maxItemFailures: 8,
      tirionMaxModelRequests: 9
    });
    expect(config).toEqual({
      productRepo: "/p",
      worktreeRoot: "/w",
      completedItems: ["R1a", "R6c"],
      sharedInfrastructure: [],
      hotPaths: DEFAULT_CONFIG.hotPaths,
      itemPaths: {},
      models: { plan: "m1", report: "m2", baseUrl: "https://x" },
      budgets: { nightlyUsd: 1, planRunUsd: 2, reportRunUsd: 3 },
      timeouts: { tirionSeconds: 4, commandSeconds: 5 },
      patrolIntervalMinutes: 6,
      defaultHours: 7,
      maxItemFailures: 8,
      tirionMaxModelRequests: 9
    });
    completed.push("mutated");
    expect(config.completedItems).toEqual(["R1a", "R6c"]);
  });

  it("rejects malformed config fields", () => {
    expect(() => parseConfig(null)).toThrow("root");
    expect(() => parseConfig([])).toThrow("root");
    expect(() => parseConfig({ models: "x" })).toThrow("models");
    expect(() => parseConfig({ budgets: [] })).toThrow("budgets");
    expect(() => parseConfig({ timeouts: 3 })).toThrow("timeouts");
    expect(() => parseConfig({ completedItems: "R1a" })).toThrow("completedItems");
    expect(() => parseConfig({ completedItems: [1] })).toThrow("completedItems");
    expect(() => parseConfig({ productRepo: "" })).toThrow("productRepo");
    expect(() => parseConfig({ productRepo: 4 })).toThrow("productRepo");
    expect(() => parseConfig({ budgets: { nightlyUsd: 0 } })).toThrow("nightlyUsd");
    expect(() => parseConfig({ patrolIntervalMinutes: "10" })).toThrow("patrolIntervalMinutes");
    expect(() => parseConfig({ tirionMaxModelRequests: 0 })).toThrow("positive integer");
    expect(() => parseConfig({ tirionMaxModelRequests: -5 })).toThrow("positive integer");
    expect(() => parseConfig({ tirionMaxModelRequests: 1.5 })).toThrow("positive integer");
    expect(() => parseConfig({ tirionMaxModelRequests: "250" })).toThrow("positive integer");
  });

  it("loads the committed config file and expands home paths", async () => {
    const config = await loadConfig(join(process.cwd(), "config", "crew.json"));
    expect(config.completedItems).toContain("R14a");
    expect(config.completedItems).not.toContain("R14b");
    expect(config.tirionMaxModelRequests).toBe(250);
    expect(expandHome("~", "/home/n")).toBe("/home/n");
    expect(expandHome("~/night/worktrees", "/home/n")).toBe("/home/n/night/worktrees");
    expect(expandHome("/abs/path", "/home/n")).toBe("/abs/path");

    await withTempDir(async (dir) => {
      const file = join(dir, "crew.json");
      await writeFile(file, JSON.stringify({ productRepo: "/custom" }), "utf8");
      const loaded = await loadConfig(file);
      expect(loaded.productRepo).toBe("/custom");
    });
  });
});
