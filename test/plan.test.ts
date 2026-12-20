import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseBacklog } from "../src/backlog.js";
import {
  PLAN_MAX_OUTPUT_TOKENS,
  listSpecDocFiles,
  planItem,
  referencedSpecPaths
} from "../src/plan.js";
import { buildRetryPrompt, deterministicTaskPrompt } from "../src/task-template.js";
import type { BacklogItem, CrewConfig } from "../src/types.js";
import { readFixture, scriptedBudgetModel, withTempDir } from "./helpers.js";

const config: CrewConfig = {
  productRepo: "/home/night/work/civiclevy",
  worktreeRoot: "/home/night/night/worktrees",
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

async function fixtureItems(): Promise<BacklogItem[]> {
  return parseBacklog(await readFixture("build-pack-excerpt.md"), await readFixture("roadmap-excerpt.md"));
}

describe("task template", () => {
  it("builds a registration-style prompt with scope, cases, out of scope and done criteria", async () => {
    const items = await fixtureItems();
    const r6d = items.find((item) => item.id === "R6d");
    expect(r6d).toBeDefined();
    const prompt = deterministicTaskPrompt(r6d!, {
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: "/repo"
    });
    expect(prompt).toContain("You are working in /wt/r6d");
    expect(prompt).toContain("branch night/r6d");
    expect(prompt).toContain("Work only in your current directory; never create git worktrees or branches");
    expect(prompt).toContain("specs/registry-build-pack.md");
    expect(prompt).toContain("item R6d");
    expect(prompt).toContain("## Task: build backlog R6d (Amend the same profile)");
    expect(prompt).toContain("Out of scope: identity replacement and ownership transfer.");
    expect(prompt).toContain("Given an approved address");
    expect(prompt).toContain("gofmt -l . prints nothing");
    expect(prompt).toContain("go test -count=1 -race -coverprofile=coverage.out ./...");
    expect(prompt).toContain("go.mod/go.sum unchanged");
    expect(prompt).toContain("no new nolint or t.Skip");
    expect(prompt).toContain("every function you added or changed at 90% or more");
    expect(prompt).toContain("cognitive complexity 15 or less");
  });

  it("handles roadmap items, default out-of-scope text and go.mod allowance", async () => {
    const items = await fixtureItems();
    const e12 = items.find((item) => item.id === "E12");
    const prompt = deterministicTaskPrompt(e12!, {
      worktreePath: "/wt/e12",
      branch: "night/e12",
      productRepo: "/repo"
    });
    expect(prompt).toContain("specs/roadmap-v1.2.md");
    expect(prompt).toContain('"Extended backlog" item E12');
    expect(prompt).toContain("No explicit Given/When/Then bullets");
    expect(prompt).toContain(
      "Out of scope: everything not named in the item's description and Given/When/Then cases."
    );
  });

  it("allows go.mod changes when the item mentions it", () => {
    const item: BacklogItem = {
      id: "E0",
      title: "Rule engine",
      source: "roadmap",
      estimateMinutes: null,
      dependencies: [],
      description: "Add CEL as the sole new dependency in go.mod.",
      cases: ["Given x, when y, then z."],
      order: 0
    };
    const prompt = deterministicTaskPrompt(item, {
      worktreePath: "/wt/e0",
      branch: "night/e0",
      productRepo: "/repo"
    });
    expect(prompt).toContain("go.mod/go.sum may change only as the item allows");
    const e0NoMention: BacklogItem = { ...item, description: "Add CEL guards." };
    expect(
      deterministicTaskPrompt(e0NoMention, {
        worktreePath: "/wt/e0",
        branch: "night/e0",
        productRepo: "/repo"
      })
    ).toContain("go.mod/go.sum may change only as the item allows");
  });

  it("builds a retry prompt containing only failed checks and excerpts", () => {
    const item: BacklogItem = {
      id: "R6d",
      title: "Amend the same profile",
      source: "build-pack",
      estimateMinutes: 35,
      dependencies: ["R6c"],
      description: "d",
      cases: [],
      order: 0
    };
    const prompt = buildRetryPrompt(item, [
      { name: "gofmt", passed: false, excerpt: "main.go\n  spaces" },
      { name: "go vet", passed: true, excerpt: "" },
      { name: "coverage", passed: false, excerpt: "internal/x 80% < 85%" }
    ]);
    expect(prompt).toContain("Verification of R6d (Amend the same profile) failed");
    expect(prompt).toContain("- gofmt: main.go spaces");
    expect(prompt).toContain("- coverage: internal/x 80% < 85%");
    expect(prompt).not.toContain("go vet");
    const empty = buildRetryPrompt(item, []);
    expect(empty).toContain("verification failed with no excerpt");
  });
});

describe("plan step", () => {
  it("falls back to the deterministic template when DEEPSEEK_API_KEY is absent", async () => {
    const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
    const result = await planItem({
      item: r6d,
      config,
      env: {},
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo
    });
    expect(result.source).toBe("template");
    expect(result.costUsd).toBe(0);
    expect(result.note).toContain("DEEPSEEK_API_KEY");
    expect(result.task).toContain("## Task: build backlog R6d");
  });

  it("uses the injected agent runner and provider factory when the model is available", async () => {
    const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
    const factoryCalls: unknown[] = [];
    const provider = scriptedBudgetModel([{ content: "ignored" }]);
    const result = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: (options) => {
        factoryCalls.push(options);
        return provider;
      },
      agentRunner: async (input) => {
        expect(input.instructions).toContain("Tirion coding task prompt");
        expect(input.input).toContain("Backlog item R6d");
        expect(input.input).toContain("- Given an approved address");
        expect(input.maxRunUsd).toBe(0.25);
        expect(input.maxOutputTokens).toBe(PLAN_MAX_OUTPUT_TOKENS);
        return { content: "  MODEL TASK  ", costUsd: 0.01 };
      }
    });
    expect(result).toEqual({ task: "MODEL TASK", source: "agent", costUsd: 0.01 });
    expect(factoryCalls).toEqual([
      {
        modelId: "deepseek:deepseek-v4-flash",
        llmModel: "deepseek-v4-flash",
        baseUrl: "https://api.deepseek.com",
        apiKey: "sk-test"
      }
    ]);
  });

  it("runs through Omega runAgent with a scripted model when no runner is injected", async () => {
    const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
    const provider = scriptedBudgetModel([
      { content: "PLANNED TASK FROM OMEGA", usage: { inputTokens: 100, outputTokens: 20 } }
    ]);
    const result = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: () => provider
    });
    expect(result.source).toBe("agent");
    expect(result.task).toBe("PLANNED TASK FROM OMEGA");
    expect(result.costUsd).toBeGreaterThan(0);
    expect(provider.calls).toBe(1);
  });

  it("retries once with a shorter-plan request when the plan is truncated", async () => {
    const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
    const inputs: string[] = [];
    const result = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async (input) => {
        inputs.push(input.input);
        expect(input.maxOutputTokens).toBe(PLAN_MAX_OUTPUT_TOKENS);
        if (inputs.length === 1) return { content: "PARTIAL PLAN", costUsd: 0.02, truncated: true };
        return { content: "SHORT PLAN", costUsd: 0.03 };
      }
    });
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toContain("shorter, complete Tirion task prompt");
    expect(result).toEqual({ task: "SHORT PLAN", source: "agent", costUsd: 0.05 });
  });

  it("falls back to the template when the retried plan is also truncated", async () => {
    const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
    let calls = 0;
    const result = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => {
        calls += 1;
        return { content: "PARTIAL", costUsd: 0.02, truncated: true };
      }
    });
    expect(calls).toBe(2);
    expect(result.source).toBe("template");
    expect(result.costUsd).toBe(0.04);
    expect(result.note).toBe("plan agent output was truncated");
    expect(result.task).toContain("## Task: build backlog R6d");
  });

  it("detects a real Omega output-limit stop and retries with a shorter request", async () => {
    const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
    const provider = scriptedBudgetModel([
      {
        content: "PARTIAL PLAN",
        raw: { choices: [{ finish_reason: "length" }] },
        usage: { inputTokens: 100, outputTokens: 20 }
      },
      { content: "SHORTER PLAN", usage: { inputTokens: 100, outputTokens: 20 } }
    ]);
    const result = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: () => provider
    });
    expect(result.source).toBe("agent");
    expect(result.task).toBe("SHORTER PLAN");
    expect(provider.calls).toBe(2);
    expect(provider.requests[0]?.maxOutputTokens).toBe(PLAN_MAX_OUTPUT_TOKENS);
    expect(provider.requests[1]?.messages.some((message) => JSON.stringify(message.content).includes("shorter"))).toBe(true);
  });

  it("falls back when the agent returns empty content or throws", async () => {
    const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
    const empty = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => ({ content: "   ", costUsd: 0.02 })
    });
    expect(empty.source).toBe("template");
    expect(empty.costUsd).toBe(0.02);
    expect(empty.note).toBe("plan agent returned an empty task");

    const thrown = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => {
        throw new Error("model down");
      }
    });
    expect(thrown.source).toBe("template");
    expect(thrown.note).toBe("plan agent unavailable: model down");

    const thrownString = await planItem({
      item: r6d,
      config,
      env: { DEEPSEEK_API_KEY: "sk-test" },
      worktreePath: "/wt/r6d",
      branch: "night/r6d",
      productRepo: config.productRepo,
      providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
      agentRunner: async () => {
        throw "string failure";
      }
    });
    expect(thrownString.note).toContain("string failure");
  });

  it("gives the planner real spec files and retries once with missing paths", async () => {
    await withTempDir(async (dir) => {
      await mkdir(join(dir, "specs"), { recursive: true });
      await mkdir(join(dir, "docs"), { recursive: true });
      await writeFile(join(dir, "specs", "real.md"), "# Real", "utf8");
      await writeFile(join(dir, "docs", "guide.md"), "# Guide", "utf8");
      await writeFile(join(dir, "README.md"), "# Readme", "utf8");
      expect(await listSpecDocFiles(dir)).toEqual(["docs/guide.md", "README.md", "specs/real.md"]);
      expect(referencedSpecPaths("Read specs/real.md and `docs/missing.md`.")).toEqual([
        "specs/real.md",
        "docs/missing.md"
      ]);
      const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
      const inputs: string[] = [];
      const instructions: string[] = [];
      const result = await planItem({
        item: r6d,
        config,
        env: { DEEPSEEK_API_KEY: "sk-test" },
        worktreePath: dir,
        branch: "night/r6d",
        productRepo: config.productRepo,
        providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
        agentRunner: async (input) => {
          inputs.push(input.input);
          instructions.push(input.instructions);
          if (inputs.length === 1) return { content: "Read specs/missing.md.", costUsd: 0.01 };
          return { content: "Read specs/real.md.", costUsd: 0.02 };
        }
      });
      expect(result).toEqual({ task: "Read specs/real.md.", source: "agent", costUsd: 0.03 });
      expect(inputs).toHaveLength(2);
      expect(inputs[0]).toContain("- specs/real.md");
      expect(inputs[0]).toContain("- docs/guide.md");
      expect(inputs[1]).toContain("specs/missing.md");
      expect(instructions[0]).toContain("work only in its current directory");
      expect(instructions[0]).toContain("never create git worktrees or branches");
      expect(instructions[0]).not.toContain("worktree and branch statement");
    });
  });

  it("falls back to the template when the missing-spec retry still names missing files", async () => {
    await withTempDir(async (dir) => {
      await mkdir(join(dir, "specs"), { recursive: true });
      await writeFile(join(dir, "specs", "real.md"), "# Real", "utf8");
      const r6d = (await fixtureItems()).find((item) => item.id === "R6d")!;
      let calls = 0;
      const result = await planItem({
        item: r6d,
        config,
        env: { DEEPSEEK_API_KEY: "sk-test" },
        worktreePath: dir,
        branch: "night/r6d",
        productRepo: config.productRepo,
        providerFactory: () => scriptedBudgetModel([{ content: "x" }]),
        agentRunner: async () => {
          calls += 1;
          return { content: `Read specs/missing-${calls}.md.`, costUsd: 0.02 };
        }
      });
      expect(calls).toBe(2);
      expect(result.source).toBe("template");
      expect(result.costUsd).toBe(0.04);
      expect(result.note).toContain("specs/missing-2.md");
      expect(result.task).toContain("## Task: build backlog R6d");
    });
  });
});
