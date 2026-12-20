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
 * Prioritizes ready infrastructure, preserving file order within each group.
 * Picks the first backlog item whose dependencies are all completed
 * or shipped by the crew. Completed items, shipped items and items blocked after
 * repeated failure are skipped.
 */
export function pickItem(input: {
  items: readonly BacklogItem[];
  completed: readonly string[];
  ledger: Ledger;
  maxFailures: number;
  sharedInfrastructure?: readonly string[];
  inFlight?: readonly string[];
  failedTonight?: ReadonlyMap<string, string>;
}): PickResult {
  const completed = new Set(input.completed);
  const skipped: SkippedItem[] = [];
  const newlyBlocked: SkippedItem[] = [];

  const shared = new Set(input.sharedInfrastructure);
  const inFlight = new Set(input.inFlight?.map((id) => id.toLowerCase()));
  for (const id of shared) {
    if (!completed.has(id) && input.ledger.shipped[id]) inFlight.add(id.toLowerCase());
  }
  const barrier = [...shared].some((id) => inFlight.has(id.toLowerCase()));
  const items = [...input.items].sort((a, b) => Number(shared.has(b.id)) - Number(shared.has(a.id)));
  for (const item of items) {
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
      const failedDeps = missing.filter(
        (dep) => input.failedTonight?.has(dep) === true || (input.ledger.failures[dep] ?? 0) > 0
      );
      if (failedDeps.length > 0) {
        const details = failedDeps.map((dep) => {
          const reason = input.failedTonight?.get(dep) ?? input.ledger.lastFailureReason[dep];
          return reason !== undefined && reason !== "" ? `${dep} (${reason})` : dep;
        });
        skipped.push({ id: item.id, reason: `dependency not shipped: ${details.join(", ")}` });
      } else {
        skipped.push({ id: item.id, reason: `waiting on ${missing.join(", ")}` });
      }
      continue;
    }
    if (barrier || (shared.has(item.id) && inFlight.size > 0)) {
      skipped.push({ id: item.id, reason: "shared infrastructure must land alone" });
      return { picked: null, skipped, newlyBlocked };
    }
    if (inFlight.has(item.id.toLowerCase())) {
      skipped.push({ id: item.id, reason: "already in flight" });
      continue;
    }
    return { picked: item, skipped, newlyBlocked };
  }

  return { picked: null, skipped, newlyBlocked };
}
