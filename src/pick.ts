import type { BacklogItem, Ledger } from "./types.js";

export interface SkippedItem {
  id: string;
  reason: string;
}

export interface PickResult {
  picked: BacklogItem | null;
  skipped: SkippedItem[];
  newlyBlocked: SkippedItem[];
}

/**
 * Picks the first backlog item (file order) whose dependencies are all completed
 * or shipped by the crew. Completed items, shipped items and items blocked after
 * repeated failure are skipped.
 */
export function pickItem(input: {
  items: readonly BacklogItem[];
  completed: readonly string[];
  ledger: Ledger;
  maxFailures: number;
}): PickResult {
  const completed = new Set(input.completed);
  const skipped: SkippedItem[] = [];
  const newlyBlocked: SkippedItem[] = [];

  for (const item of input.items) {
    if (completed.has(item.id)) {
      skipped.push({ id: item.id, reason: "completed" });
      continue;
    }
    if (input.ledger.shipped[item.id]) {
      skipped.push({ id: item.id, reason: "shipped" });
      continue;
    }
    const failures = input.ledger.failures[item.id] ?? 0;
    if (failures >= input.maxFailures) {
      const reason =
        input.ledger.blocked[item.id] ??
        input.ledger.lastFailureReason[item.id] ??
        `failed ${failures} times`;
      if (!input.ledger.blocked[item.id]) {
        newlyBlocked.push({ id: item.id, reason });
      }
      skipped.push({ id: item.id, reason: `blocked: ${reason}` });
      continue;
    }
    const missing = item.dependencies.filter((dep) => !completed.has(dep) && !input.ledger.shipped[dep]);
    if (missing.length > 0) {
      skipped.push({ id: item.id, reason: `waiting on ${missing.join(", ")}` });
      continue;
    }
    return { picked: item, skipped, newlyBlocked };
  }

  return { picked: null, skipped, newlyBlocked };
}
