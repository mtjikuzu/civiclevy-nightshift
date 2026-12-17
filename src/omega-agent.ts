import { InMemoryTraceSink, chatCompletionsModel, runAgent, type ModelProvider } from "@future-agi/omega-core";

export interface DeepSeekProviderOptions {
  modelId: string;
  llmModel: string;
  baseUrl: string;
  apiKey?: string;
}

/** DeepSeek model through Omega's OpenAI-compatible Chat Completions provider. */
export function createDeepSeekProvider(options: DeepSeekProviderOptions): ModelProvider {
  return chatCompletionsModel({
    id: options.modelId,
    baseUrl: options.baseUrl,
    model: options.llmModel,
    ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {})
  });
}

export interface AgentProviderFactoryOptions {
  modelId: string;
  llmModel: string;
  baseUrl: string;
  apiKey?: string;
}

export type AgentProviderFactory = (options: AgentProviderFactoryOptions) => ModelProvider;

/** Illustrative DeepSeek rates used only to enforce the per-run spend budget. */
export const DEFAULT_PRICE_TABLE_ENTRY = {
  inputPerMillionUsd: 0.28,
  outputPerMillionUsd: 1.1
};

export interface OmegaAgentTaskInput {
  name: string;
  instructions: string;
  input: string;
  provider: ModelProvider;
  maxRunUsd: number;
  maxOutputTokens?: number;
}

export interface OmegaAgentTaskResult {
  content: string;
  costUsd: number;
  truncated?: boolean;
}

/** Runs one Omega agent with a per-run spend budget and reads its settled cost. */
export async function runOmegaAgentTask(input: OmegaAgentTaskInput): Promise<OmegaAgentTaskResult> {
  const trace = new InMemoryTraceSink();
  const run =
    input.maxOutputTokens !== undefined
      ? { modelSettings: { maxOutputTokens: input.maxOutputTokens } }
      : undefined;
  const output = await runAgent(
    {
      name: input.name,
      instructions: input.instructions,
      model: input.provider.id,
      tools: []
    },
    input.input,
    {
      providers: [input.provider],
      trace,
      spendBudget: {
        maxRunUsd: input.maxRunUsd,
        priceTable: { [input.provider.id]: DEFAULT_PRICE_TABLE_ENTRY },
        ...(input.maxOutputTokens !== undefined ? { reserveOutputTokens: input.maxOutputTokens } : {})
      },
      ...(run !== undefined ? { run } : {})
    }
  );

  let costUsd = 0;
  for (const event of trace.events) {
    if (event.kind !== "model.spend_budget.settled") continue;
    const data = event.data as Record<string, unknown> | undefined;
    if (data && typeof data.costUsd === "number") costUsd += data.costUsd;
  }
  if (costUsd === 0 && typeof output.usage?.costUsd === "number") {
    costUsd = output.usage.costUsd;
  }

  const content =
    typeof output.content === "string"
      ? output.content
      : output.content
          .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
          .join("");

  const truncated =
    output.outputTruncation !== undefined ||
    output.truncated === true ||
    output.truncation !== undefined;
  return {
    content,
    costUsd: Math.round(costUsd * 1_000_000) / 1_000_000,
    ...(truncated ? { truncated: true } : {})
  };
}
