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

  it("raises max output tokens and reports a provider output-limit stop as truncated", async () => {
    const truncatedProvider = scriptedBudgetModel([
      {
        content: "partial plan",
        raw: { choices: [{ finish_reason: "length" }] },
        usage: { inputTokens: 100, outputTokens: 50 }
      }
    ]);
    const truncated = await runOmegaAgentTask({
      name: "Planner",
      instructions: "Plan",
      input: "do it",
      provider: truncatedProvider,
      maxRunUsd: 1,
      maxOutputTokens: 8_192
    });
    expect(truncated.truncated).toBe(true);
    expect(truncated.content).toBe("partial plan");
    expect(truncatedProvider.requests[0]?.maxOutputTokens).toBe(8_192);

    const completeProvider = scriptedBudgetModel([{ content: "complete plan" }]);
    const complete = await runOmegaAgentTask({
      name: "Planner",
      instructions: "Plan",
      input: "do it",
      provider: completeProvider,
      maxRunUsd: 1
    });
    expect(complete.truncated).toBeUndefined();
    expect(complete.content).toBe("complete plan");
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
