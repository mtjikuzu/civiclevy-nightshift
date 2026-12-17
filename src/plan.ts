import type { ModelProvider } from "@future-agi/omega-core";
import {
  DEFAULT_PRICE_TABLE_ENTRY,
  createDeepSeekProvider,
  runOmegaAgentTask,
  type AgentProviderFactory
} from "./omega-agent.js";
import { deterministicTaskPrompt } from "./task-template.js";
import type { BacklogItem, CrewConfig } from "./types.js";

export interface PlanDependencies {
  item: BacklogItem;
  config: CrewConfig;
  env: Record<string, string | undefined>;
  worktreePath: string;
  branch: string;
  productRepo: string;
  providerFactory?: AgentProviderFactory;
  agentRunner?: (input: {
    name: string;
    instructions: string;
    input: string;
    provider: ModelProvider;
    maxRunUsd: number;
  }) => Promise<{ content: string; costUsd: number }>;
}

export interface PlanResult {
  task: string;
  source: "agent" | "template";
  costUsd: number;
  note?: string;
}

const PLAN_INSTRUCTIONS = `You write one self-contained Tirion coding task prompt for a Go + PostgreSQL repository.
Follow the structure of the hand-run prompt: worktree and branch statement, which spec files and sections to read, task scope, what to build on, out of scope, every Given/When/Then case as a test, done criteria (gofmt, go vet, golangci-lint, race tests with the test database, coverage 85% per package and 90% for new packages, no edited migrations, no nolint or t.Skip), shell rules, and a short finish summary.
Return only the task prompt text.`;

export function planAgentInput(item: BacklogItem): string {
  const cases = item.cases.length > 0 ? item.cases.map((entry) => `- ${entry}`).join("\n") : "(none listed)";
  return `Backlog item ${item.id}: ${item.title}
Source: ${item.source}
Dependencies: ${item.dependencies.join(", ") || "none"}
Description:
${item.description}
Given/When/Then cases:
${cases}
Write the Tirion task prompt for this item.`;
}

/** Plan step: Omega agent through DeepSeek, with a deterministic template fallback. */
export async function planItem(deps: PlanDependencies): Promise<PlanResult> {
  const templateOptions = {
    worktreePath: deps.worktreePath,
    branch: deps.branch,
    productRepo: deps.productRepo
  };
  const fallback = (note?: string): PlanResult => ({
    task: deterministicTaskPrompt(deps.item, templateOptions),
    source: "template",
    costUsd: 0,
    ...(note !== undefined ? { note } : {})
  });

  const apiKey = deps.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    return fallback("DEEPSEEK_API_KEY is not set");
  }

  try {
    const factory = deps.providerFactory ?? createDeepSeekProvider;
    const provider = factory({
      modelId: `deepseek:${deps.config.models.plan}`,
      llmModel: deps.config.models.plan,
      baseUrl: deps.config.models.baseUrl,
      apiKey
    });
    const runner = deps.agentRunner ?? runOmegaAgentTask;
    const result = await runner({
      name: "CivicLevy planner",
      instructions: PLAN_INSTRUCTIONS,
      input: planAgentInput(deps.item),
      provider,
      maxRunUsd: deps.config.budgets.planRunUsd
    });
    const task = result.content.trim();
    if (task === "") {
      return { ...fallback("plan agent returned an empty task"), costUsd: result.costUsd };
    }
    return { task, source: "agent", costUsd: result.costUsd };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fallback(`plan agent unavailable: ${message}`);
  }
}

export { DEFAULT_PRICE_TABLE_ENTRY };
