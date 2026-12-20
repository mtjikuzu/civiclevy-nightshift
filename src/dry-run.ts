import { join } from "node:path";
import { loadBacklogFiles } from "./backlog.js";
import { expandHome } from "./config.js";
import { emptyLedger } from "./ledger.js";
import { pickItem } from "./pick.js";
import { deterministicTaskPrompt } from "./task-template.js";
import type { BacklogItem, CrewConfig, Ledger } from "./types.js";

export interface DryRunOptions {
  config: CrewConfig;
  productRepo: string;
  fallbackDir: string;
  home?: string;
  ledger?: Ledger;
  readFileImpl?: (path: string) => Promise<string>;
  print?: (text: string) => void;
}

export interface DryRunResult {
  item: BacklogItem;
  task: string;
  branch: string;
  worktreePath: string;
}

/**
 * Dry run: Pick and Plan with the deterministic template only. It reads the specs
 * read-only, makes no model call and writes no state or product repository file.
 */
export async function runDryRun(options: DryRunOptions): Promise<DryRunResult> {
  const print = options.print ?? ((text: string) => process.stdout.write(`${text}\n`));
  const items = await loadBacklogFiles({
    productRepo: options.productRepo,
    fallbackDir: options.fallbackDir,
    ...(options.readFileImpl ? { readFileImpl: options.readFileImpl } : {})
  });
  const result = pickItem({
    items,
    completed: options.config.completedItems,
    sharedInfrastructure: options.config.sharedInfrastructure,
    ledger: options.ledger ?? emptyLedger(),
    maxFailures: options.config.maxItemFailures
  });
  if (!result.picked) {
    throw new Error("No pickable backlog item for the dry run");
  }
  const item = result.picked;
  const branch = `night/${item.id.toLowerCase()}`;
  const worktreeRoot = expandHome(options.config.worktreeRoot, options.home);
  const worktreePath = join(worktreeRoot, item.id.toLowerCase());
  const task = deterministicTaskPrompt(item, {
    worktreePath,
    branch,
    productRepo: options.productRepo
  });
  print(`Dry run: picked ${item.id} · ${item.title}`);
  print(`Branch: ${branch}`);
  print(`Worktree: ${worktreePath}`);
  print("Model call: skipped (deterministic template)");
  print("");
  print("---");
  print(task);
  return { item, task, branch, worktreePath };
}
