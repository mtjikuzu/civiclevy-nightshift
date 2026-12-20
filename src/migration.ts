import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CrewDependencies } from "./crew.js";
import { withStateLock, writeFileAtomic } from "./state.js";
import { MIGRATIONS_DIR } from "./verify.js";

interface Reservation {
  item: string;
  number: number;
  reservedAt: string;
}

type Context = Pick<CrewDependencies, "paths" | "config" | "runner" | "clock">;

function recordPath(deps: Context): string {
  return join(dirname(deps.paths.stateFile), "migrations.json");
}

export async function reservations(deps: Context): Promise<Reservation[]> {
  let raw: string;
  try {
    raw = await readFile(recordPath(deps), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.some((row) => typeof row?.item !== "string" ||
      !Number.isSafeInteger(row.number) || row.number < 1 || !Number.isFinite(Date.parse(row.reservedAt)))) {
    throw new Error("Invalid migration reservations");
  }
  return rows;
}

async function update<T>(deps: Context, edit: (rows: Reservation[]) => Promise<T>): Promise<T> {
  const path = recordPath(deps);
  return withStateLock(path, async () => {
    const rows = await reservations(deps);
    const result = await edit(rows);
    await writeFileAtomic(path, JSON.stringify(rows, null, 2) + "\n");
    return result;
  });
}

export function migrationRule(number: string): string {
  return `If this item needs a goose migration, use exactly ${number} as its filename prefix. Do not choose another number or edit applied migrations.`;
}

export async function reserveMigration(deps: Context, item: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(item)) throw new Error("Invalid item id");
  const git = async (args: string[]) => {
    const result = await deps.runner.run({
      command: "git", args: ["-C", deps.paths.productRepo, ...args], timeoutMs: deps.config.timeouts.commandSeconds * 1000
    });
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
    return result.stdout;
  };
  await git(["fetch", "origin", "main"]);
  return update(deps, async (rows) => {
    const existing = rows.find((row) => row.item.toLowerCase() === item.toLowerCase());
    if (existing) return String(existing.number).padStart(5, "0");
    const shared = new Set(deps.config.sharedInfrastructure.map((id) => id.toLowerCase()));
    if (rows.some((row) => shared.has(row.item.toLowerCase()) || shared.has(item.toLowerCase()))) {
      throw new Error("Shared infrastructure must land alone");
    }
    const tree = await git(["ls-tree", "-r", "--name-only", "origin/main", "--", MIGRATIONS_DIR]);
    let highest = Math.max(0, ...rows.map((row) => row.number));
    for (const path of tree.split(/\r?\n/)) {
      const match = /(?:^|\/)(\d+)_.*\.(?:sql|go)$/.exec(path);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
    const number = highest + 1;
    if (!Number.isSafeInteger(number)) throw new Error("Migration number out of range");
    rows.push({ item, number, reservedAt: deps.clock.now().toISOString() });
    return String(number).padStart(5, "0");
  });
}

export async function releaseMigration(deps: Context, item: string, closedAt?: string): Promise<void> {
  await update(deps, async (rows) => {
    const index = rows.findIndex((row) => row.item.toLowerCase() === item.toLowerCase() &&
      (closedAt === undefined || Date.parse(row.reservedAt) <= Date.parse(closedAt)));
    if (index !== -1) rows.splice(index, 1);
  });
}
