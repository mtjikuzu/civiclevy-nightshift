import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import {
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
  maxOutputTokens?: number;
  }) => Promise<{ content: string; costUsd: number; truncated?: boolean }>;
}

export interface PlanResult {
  task: string;
  source: "agent" | "template";
  costUsd: number;
  note?: string;
}

const PLAN_INSTRUCTIONS = `You write one self-contained Tirion coding task prompt for a Go + PostgreSQL repository.
The crew already created the item worktree and runs Tirion in it as its current directory. Tell the builder to work only in its current directory, never create git worktrees or branches, and never write outside it. Do not include a worktree creation command or branch instruction.
Use only spec and doc file paths from the provided list; never name a file that is not in the list.
Follow the structure of the hand-run prompt: which spec files and sections to read, task scope, what to build on, out of scope, every Given/When/Then case as a test, done criteria (gofmt, go vet, golangci-lint, race tests with the test database, coverage 85% per package and 90% for new packages, no edited migrations, no nolint or t.Skip), shell rules, and a short finish summary.
Return only the task prompt text.`;

export const PLAN_MAX_OUTPUT_TOKENS = 8_192;

const SKIP_DIRS = new Set([".git", "node_modules", ".worktrees", "coverage"]);

async function walkMarkdown(root: string, relativeDir: string, files: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(join(root, relativeDir), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const relativePath = `${relativeDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walkMarkdown(root, relativePath, files);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(relativePath);
    }
  }
}

/** Lists the real spec and doc markdown files present in the item worktree. */
export async function listSpecDocFiles(worktreePath: string): Promise<string[]> {
  const files: string[] = [];
  for (const dir of ["specs", "docs"]) await walkMarkdown(worktreePath, dir, files);
  for (const rootDoc of ["ARCHITECTURE.md", "README.md", "AGENTS.md"]) {
    try {
      const info = await stat(join(worktreePath, rootDoc));
      if (info.isFile()) files.push(rootDoc);
    } catch {
      // Missing root doc is fine.
    }
  }
  return [...new Set(files)].sort((a, b) => a.localeCompare(b));
}

/** Extracts spec and doc paths referenced by a generated plan. */
export function referencedSpecPaths(task: string): string[] {
  const found = new Set<string>();
  const pathPattern = /(?:^|[^A-Za-z0-9_./-])((?:specs|docs)\/[A-Za-z0-9_./-]+)/g;
  for (const match of task.matchAll(pathPattern)) {
    const path = (match[1] ?? "").replace(/[.,;:!?]+$/, "");
    if (path !== "") found.add(path);
  }
  const rootPattern = /(?:^|[^A-Za-z0-9_./-])(ARCHITECTURE\.md|README\.md|AGENTS\.md)\b/g;
  for (const match of task.matchAll(rootPattern)) {
    const path = match[1] ?? "";
    if (path !== "") found.add(path);
  }
  return [...found];
}

export function planAgentInput(
  item: BacklogItem,
  shorter = false,
  specFiles: readonly string[] = [],
  missingSpecFiles: readonly string[] = []
): string {
  const cases = item.cases.length > 0 ? item.cases.map((entry) => `- ${entry}`).join("\n") : "(none listed)";
  const shortenNote = shorter
    ? "\nThe previous plan was cut off at the model output limit. Return a shorter, complete Tirion task prompt that fits within the output limit; keep all required sections and cases but be concise."
    : "";
  const specList =
    specFiles.length > 0
      ? specFiles.map((file) => `- ${file}`).join("\n")
      : "(no spec or doc markdown files were found in the worktree)";
  let missingNote = "";
  if (missingSpecFiles.length > 0) {
    missingNote = `\nThe previous plan named spec files that do not exist in the worktree:\n${missingSpecFiles.map((file) => `- ${file}`).join("\n")}\nRewrite the prompt using only real files from the list above; do not mention missing files.`;
  }
  return `Backlog item ${item.id}: ${item.title}
Source: ${item.source}
Dependencies: ${item.dependencies.join(", ") || "none"}
Real spec and doc files in the worktree (use only these paths):
${specList}
Description:
${item.description}
Given/When/Then cases:
${cases}
Write the Tirion task prompt for this item.${shortenNote}${missingNote}`;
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
    const specFiles = await listSpecDocFiles(deps.worktreePath);
    const knownSpecs = new Set(specFiles);
    let totalCostUsd = 0;
    const ask = async (shorter: boolean, missingSpecFiles: readonly string[] = []) => {
      const response = await runner({
        name: "CivicLevy planner",
        instructions: PLAN_INSTRUCTIONS,
        input: planAgentInput(deps.item, shorter, specFiles, missingSpecFiles),
        provider,
        maxRunUsd: deps.config.budgets.planRunUsd,
        maxOutputTokens: PLAN_MAX_OUTPUT_TOKENS
      });
      totalCostUsd += response.costUsd;
      return response;
    };
    let result = await ask(false);
    if (result.truncated === true) {
      const retry = await ask(true);
      if (retry.truncated === true) {
        return { ...fallback("plan agent output was truncated"), costUsd: totalCostUsd };
      }
      result = retry;
    }
    let task = result.content.trim();
    if (task === "") {
      return { ...fallback("plan agent returned an empty task"), costUsd: totalCostUsd };
    }
    const missing = referencedSpecPaths(task).filter((path) => !knownSpecs.has(path));
    if (missing.length > 0) {
      const retry = await ask(false, missing);
      if (retry.truncated === true) {
        return { ...fallback("plan agent output was truncated"), costUsd: totalCostUsd };
      }
      task = retry.content.trim();
      if (task === "") {
        return { ...fallback("plan agent returned an empty task"), costUsd: totalCostUsd };
      }
      const stillMissing = referencedSpecPaths(task).filter((path) => !knownSpecs.has(path));
      if (stillMissing.length > 0) {
        return {
          ...fallback(`plan referenced missing spec files: ${stillMissing.join(", ")}`),
          costUsd: totalCostUsd
        };
      }
    }
    return { task, source: "agent", costUsd: totalCostUsd };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fallback(`plan agent unavailable: ${message}`);
  }
}

export { DEFAULT_PRICE_TABLE_ENTRY } from "./omega-agent.js";
