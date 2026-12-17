import { describe, expect, it } from "vitest";
import { createDeepSeekProvider, runOmegaAgentTask } from "../src/omega-agent.js";
import { scriptedBudgetModel } from "./helpers.js";

describe("omega agent helpers", () => {
  it("builds a DeepSeek chat completions provider", () => {
    const withKey = createDeepSeekProvider({
      modelId: "deepseek:deepseek-v4-flash",
      llmModel: "deepseek-v4-flash",
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-test"
    });
    expect(withKey.id).toBe("deepseek:deepseek-v4-flash");
    expect(typeof withKey.generate).toBe("function");
    const withoutKey = createDeepSeekProvider({
      modelId: "deepseek:m",
      llmModel: "m",
      baseUrl: "https://api.deepseek.com"
    });
    expect(withoutKey.id).toBe("deepseek:m");
  });

  it("runs an agent with a per-run spend budget and returns content and settled cost", async () => {
    const provider = scriptedBudgetModel([
      { content: "planned task", usage: { inputTokens: 100, outputTokens: 50 } }
    ]);
    const result = await runOmegaAgentTask({
      name: "Planner",
      instructions: "Plan",
      input: "do it",
      provider,
      maxRunUsd: 1
    });
    expect(result.content).toBe("planned task");
    expect(result.costUsd).toBeGreaterThan(0);
    expect(provider.calls).toBe(1);
  });

  it("surfaces provider failures", async () => {
    const provider = scriptedBudgetModel([new Error("boom")]);
    await expect(
      runOmegaAgentTask({
        name: "Planner",
        instructions: "Plan",
        input: "do it",
        provider,
        maxRunUsd: 1
      })
    ).rejects.toThrow("boom");
  });
});
