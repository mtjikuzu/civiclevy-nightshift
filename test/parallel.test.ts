import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseBacklog } from "../src/backlog.js";
import { parseConfig } from "../src/config.js";
import { createCrewPaths } from "../src/crew.js";
import { releaseMigration, reservations, reserveMigration } from "../src/migration.js";
import { planDispatch } from "../src/overlap.js";
import { FakeClock, fail, ok, runnerFrom, withTempDir } from "./helpers.js";

function context(dir: string) {
  return {
    paths: createCrewPaths({ repoRoot: dir, productRepo: "/product", worktreeRoot: "/trees" }),
    clock: new FakeClock(new Date("2026-01-01T01:00:00Z")),
    config: parseConfig({}),
    runner: runnerFrom(({ args }) => args?.includes("fetch") ? ok() : ok([
      "internal/store/migrations/00050_init.sql",
      "internal/store/migrations/00004_old.sql",
      "internal/store/migrations/99999_notes.md"
    ].join("\n")))
  };
}

describe("goose reservations", () => {
  it("serializes concurrent allocation and keeps each assignment through restarts", async () => {
    await withTempDir(async (dir) => {
      const ids = ["E12a", "E12b", "E12c", "E12d", "E12e"];
      const numbers = await Promise.all(ids.map((id) => reserveMigration(context(dir), id)));
      expect([...numbers].sort()).toEqual(["00051", "00052", "00053", "00054", "00055"]);
      const deps = context(dir);
      expect(await reserveMigration(deps, "e12a")).toBe(numbers[0]);
      await releaseMigration(deps, "E12a", "2025-12-01");
      expect(await reservations(deps)).toHaveLength(5);
      await releaseMigration(deps, "E12a");
      expect(await reservations(deps)).toHaveLength(4);
      deps.runner = runnerFrom(() => ok("internal/store/migrations/00100_later.sql"));
      expect(await reserveMigration(deps, "E13")).toBe("00101");
    });
  });

  it("fails closed on malformed state or git errors and releases the lock", async () => {
    await withTempDir(async (dir) => {
      const deps = context(dir);
      await expect(reserveMigration(deps, "../item")).rejects.toThrow("Invalid");
      deps.runner = runnerFrom(({ args }) => args?.includes("fetch") ? ok() : fail());
      await expect(reserveMigration(deps, "A")).rejects.toThrow("ls-tree");
      await writeFile(join(dir, "state", "migrations.json"), '[{"item":"A"}]');
      await expect(reserveMigration(deps, "A")).rejects.toThrow("Invalid migration");
      await writeFile(join(dir, "state", "migrations.json"), "[]");
      expect(await reserveMigration(context(dir), "A")).toBe("00051");
    });
  });

  it("excludes shared infrastructure in both directions, including simultaneous starts", async () => {
    await withTempDir(async (dir) => {
      const deps = context(dir);
      deps.config.sharedInfrastructure = ["Store"];
      const results = await Promise.allSettled(["Store", "E1"].map((id) => reserveMigration(deps, id)));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const [row] = await reservations(deps);
      await releaseMigration(deps, row.item);
      await reserveMigration(deps, "Store");
      await expect(reserveMigration(deps, "E1")).rejects.toThrow("land alone");
      await releaseMigration(deps, "Store");
      await reserveMigration(deps, "E1");
      await expect(reserveMigration(deps, "Store")).rejects.toThrow("land alone");
    });
  });
});

describe("parallel dispatch", () => {
  it("orders shared work first, isolates unknown scope and separates overlapping paths", () => {
    const config = parseConfig({
      sharedInfrastructure: ["DB"],
      itemPaths: { E1: ["internal/store/migrations/00051_a.sql"], E2: ["internal/store/migrations/00052_b.sql"],
        E3: ["internal/registration/service.go"], E4: ["internal/registration/service.go"] }
    });
    const plan = planDispatch(["E1", "E2", "DB", "E3", "E4", "Unknown"], [], config);
    expect(plan.map(({ id, batch }) => [id, batch])).toEqual([
      ["DB", 1], ["E1", 2], ["E3", 2], ["E2", 3], ["E4", 3], ["Unknown", 4]
    ]);
    expect(plan[3].reason).toContain("internal/store/migrations/");
    expect(plan[4].reason).toContain("registration/service.go");
    expect(plan[5].reason).toContain("unknown");
  });

  it("uses backlog hints, configured paths and dependencies before grouping", () => {
    const items = parseBacklog("", [
      "### E1 · Add HTTP endpoint", "### E2 · List", "- Given a new route",
      "### E3 · Work | Depends on E1", "Change internal/new.go", "### E4 · More", "Edit internal/new.go"
    ].join("\n"));
    const plan = planDispatch(["E3", "E1", "E2", "E4"], items,
      parseConfig({ hotPaths: ["cmd/civiclevy/main.go", "internal/new.go"] }));
    expect(plan.map(({ id, batch }) => [id, batch])).toEqual([["E1", 1], ["E4", 1], ["E3", 2], ["E2", 2]]);
    expect(plan[2].reason).toBe("after E1");
    expect(plan[3].reason).toContain("main.go");
    items[0].dependencies = ["E3"];
    expect(() => planDispatch(["E1", "E3"], items, parseConfig({}))).toThrow("Cyclic");
    expect(() => planDispatch(["E1", "E1"], items, parseConfig({}))).toThrow("Duplicate");
    expect(() => parseConfig({ itemPaths: { E1: 1 } })).toThrow("E1");
    expect(() => parseConfig({ hotPaths: [""] })).toThrow("hotPaths");
    expect(() => parseConfig({ sharedInfrastructure: true })).toThrow("sharedInfrastructure");
  });
});
