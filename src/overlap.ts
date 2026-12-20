import type { BacklogItem, CrewConfig } from "./types.js";

interface Candidate {
  id: string;
  dependencies: string[];
  paths: string[];
  alone?: string;
}

function hints(text: string, path: string): boolean {
  if (text.includes(path.toLowerCase())) return true;
  if (path.includes("migration") || path.endsWith("store_test.go")) return /\b(migrations?|goose|schema)\b/i.test(text);
  if (path.endsWith("registration/service.go")) return /\bregistration(s)?\b/i.test(text);
  if (/httproute|server\.go|api\.go|handler\.go|main\.go/.test(path)) {
    return /\b(routes?|routing|endpoints?|handlers?|http|api|GET|POST|PUT|PATCH|DELETE)\b/i.test(text);
  }
  return false;
}

function intersects(file: string, hotPath: string): boolean {
  const normalize = (path: string) => path.replace(/^\.\//, "").replace(/\/$/, "");
  const actual = normalize(file);
  const hot = normalize(hotPath);
  return actual === hot || actual.startsWith(hot + "/") || hot.startsWith(actual + "/");
}

function candidate(id: string, item: BacklogItem | undefined, config: CrewConfig): Candidate {
  const declared = config.itemPaths[id];
  const text = item ? [item.title, item.description, ...item.cases].join(" ").toLowerCase() : "";
  const paths = config.hotPaths.filter((path) =>
    declared?.some((file) => intersects(file, path)) || hints(text, path)
  );
  const result: Candidate = { id, dependencies: item?.dependencies ?? [], paths };
  if (config.sharedInfrastructure.includes(id)) result.alone = "shared infrastructure must merge first";
  else if (!declared?.length && !paths.length) result.alone = "unknown paths, run alone";
  return result;
}

export interface DispatchEntry {
  id: string;
  batch: number;
  reason: string;
}

/** Each batch may run in parallel. Dependencies and singletons form barriers between batches. */
export function planDispatch(ids: string[], backlog: BacklogItem[], config: CrewConfig): DispatchEntry[] {
  const pending = new Map<string, Candidate>();
  const unique = new Set<string>();
  for (const id of ids) {
    if (unique.has(id.toLowerCase()) || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error(`Duplicate or invalid item: ${id}`);
    unique.add(id.toLowerCase());
    pending.set(id, candidate(id, backlog.find((item) => item.id === id), config));
  }
  const plan: DispatchEntry[] = [];
  const reasons = new Map<string, string>();
  for (let batch = 1; pending.size; batch++) {
    const ready = [...pending.values()].filter((item) => !item.dependencies.some((dep) => pending.has(dep)));
    if (!ready.length) throw new Error("Cyclic candidate dependencies");
    const shared = ready.find((item) => config.sharedInfrastructure.includes(item.id));
    const group = shared ? [shared] : selectGroup(ready, reasons);
    for (const item of group) {
      pending.delete(item.id);
      const deps = item.dependencies.filter((dep) => ids.includes(dep));
      const reason = item.alone ?? reasons.get(item.id) ?? (deps.length ? `after ${deps.join(", ")}` : "no hot-path overlap");
      plan.push({ id: item.id, batch, reason });
    }
  }
  return plan;
}

function selectGroup(ready: Candidate[], reasons: Map<string, string>): Candidate[] {
  if (ready[0].alone) return [ready[0]];
  const owners = new Map<string, string>();
  const group: Candidate[] = [];
  for (const item of ready) {
    if (item.alone) continue;
    const conflict = item.paths.find((path) => owners.has(path));
    if (conflict) {
      reasons.set(item.id, `shares ${conflict} with ${owners.get(conflict)}`);
    } else {
      group.push(item);
      for (const path of item.paths) owners.set(path, item.id);
    }
  }
  return group;
}
