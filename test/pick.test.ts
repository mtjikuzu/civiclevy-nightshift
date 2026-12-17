import { describe, expect, it } from "vitest";
import { parseBacklog } from "../src/backlog.js";
import { buildLedgerFromNights, emptyLedger, eventsSpendUsd, itemSpendUsd, parseEventsJsonl } from "../src/ledger.js";
import { pickItem } from "../src/pick.js";
import type { BacklogItem } from "../src/types.js";
import { readFixture } from "./helpers.js";

function item(id: string, dependencies: string[] = []): BacklogItem {
  return {
    id,
    title: `Title ${id}`,
    source: "build-pack",
    estimateMinutes: 10,
    dependencies,
    description: "",
    cases: [],
    order: 0
  };
}

describe("pick", () => {
  it("picks R6d after R1a to R6c are completed in config", async () => {
    const items = parseBacklog(await readFixture("build-pack-excerpt.md"), await readFixture("roadmap-excerpt.md"));
    const result = pickItem({
      items,
      completed: ["R5a", "R5b", "R6a", "R6b", "R6c", "R4b"],
      ledger: emptyLedger(),
      maxFailures: 2
    });
    expect(result.picked?.id).toBe("R6d");
    expect(result.skipped.map((entry) => entry.id)).toContain("R5b");
  });

  it("skips items already shipped by the crew in the ledger", () => {
    const ledger = emptyLedger();
    ledger.shipped.A = {
      item: "A",
      prUrl: null,
      branch: "night/a",
      night: "2025-01-01",
      prNumber: null,
      testCount: 0,
      costUsd: 0,
      sonarGate: null
    };
    ledger.shippedOrder.push("A");
    const result = pickItem({
      items: [item("A"), item("B", ["A"])],
      completed: [],
      ledger,
      maxFailures: 2
    });
    expect(result.picked?.id).toBe("B");
    expect(result.skipped).toEqual([
      { id: "A", reason: "shipped" },
      { id: "B", reason: "waiting on A" },
      // B was returned as picked before its skip entry? Actually skipped contains prior skips only.
    ].slice(0, 1));
  });

  it("skips items with unmet dependencies, continuing to the next pickable item", () => {
    const result = pickItem({
      items: [item("A", ["X", "Y"]), item("B", ["C"]), item("C")],
      completed: [],
      ledger: emptyLedger(),
      maxFailures: 2
    });
    expect(result.picked?.id).toBe("C");
    expect(result.skipped).toEqual([
      { id: "A", reason: "waiting on X, Y" },
      { id: "B", reason: "waiting on C" }
    ]);
  });

  it("skips dependents of an item that failed or was not shipped and records the reason", () => {
    const ledger = emptyLedger();
    ledger.failures.A = 1;
    ledger.lastFailureReason.A = "build produced no changes";
    const result = pickItem({
      items: [item("A"), item("B", ["A"]), item("C")],
      completed: [],
      ledger,
      maxFailures: 2,
      failedTonight: new Map([["A", "build produced no changes"]])
    });
    expect(result.picked?.id).toBe("A");
    const none = pickItem({
      items: [item("B", ["A"]), item("C")],
      completed: [],
      ledger,
      maxFailures: 2,
      failedTonight: new Map([["A", "build produced no changes"]])
    });
    expect(none.picked?.id).toBe("C");
    expect(none.skipped).toEqual([
      { id: "B", reason: "dependency not shipped: A (build produced no changes)" }
    ]);
  });

  it("blocks an item that failed twice and returns its reason", () => {
    const ledger = emptyLedger();
    ledger.failures.A = 2;
    ledger.lastFailureReason.A = "gofmt failed";
    const result = pickItem({
      items: [item("A"), item("B")],
      completed: [],
      ledger,
      maxFailures: 2
    });
    expect(result.picked?.id).toBe("B");
    expect(result.newlyBlocked).toEqual([{ id: "A", reason: "gofmt failed" }]);
    expect(result.skipped).toEqual([{ id: "A", reason: "blocked: gofmt failed" }]);
  });

  it("does not mark an already-recorded blocked item again", () => {
    const ledger = emptyLedger();
    ledger.failures.A = 3;
    ledger.blocked.A = "still broken";
    ledger.lastFailureReason.A = "ignored";
    const result = pickItem({
      items: [item("A"), item("B")],
      completed: [],
      ledger,
      maxFailures: 2
    });
    expect(result.newlyBlocked).toEqual([]);
    expect(result.picked?.id).toBe("B");
    expect(result.skipped[0]?.reason).toBe("blocked: still broken");
  });

  it("uses a default blocked reason when no failure reason is stored", () => {
    const ledger = emptyLedger();
    ledger.failures.A = 2;
    const result = pickItem({ items: [item("A")], completed: [], ledger, maxFailures: 2 });
    expect(result.picked).toBeNull();
    expect(result.newlyBlocked[0]).toEqual({ id: "A", reason: "failed 2 times" });
  });

  it("still picks an item that failed once", () => {
    const ledger = emptyLedger();
    ledger.failures.A = 1;
    const result = pickItem({ items: [item("A")], completed: [], ledger, maxFailures: 2 });
    expect(result.picked?.id).toBe("A");
  });

  it("returns no pick when everything is completed, waiting or blocked", () => {
    const result = pickItem({
      items: [item("A"), item("B", ["C"])],
      completed: ["A"],
      ledger: emptyLedger(),
      maxFailures: 2
    });
    expect(result.picked).toBeNull();
  });
});

describe("ledger", () => {
  it("derives shipped entries, failures, blocked items and spend from events", () => {
    const nights = [
      {
        night: "2025-01-01",
        events: [
          { ts: "t1", step: "plan", item: "R6d", outcome: "agent", costUsd: 0.25 },
          { ts: "t2", step: "build", item: "R6d", outcome: "succeeded", costUsd: 1.5 },
          { ts: "t3", step: "gate", item: "R6d", outcome: "failed", reason: "gofmt failed" },
          { ts: "t4", step: "gate", item: "R6d", outcome: "failed", reason: "still failing" },
          { ts: "t5", step: "pick", item: "R6d", outcome: "blocked", reason: "still failing" },
          {
            ts: "t6",
            step: "ship",
            item: "R6e",
            outcome: "shipped",
            prUrl: "https://github.com/x/y/pull/9",
            prNumber: 9,
            branch: "night/r6e",
            testCount: 12,
            itemCostUsd: 2.5,
            sonarGate: "OK"
          }
        ]
      },
      {
        night: "2025-01-02",
        events: [{ ts: "t7", step: "ship", item: "R6e", outcome: "shipped", prUrl: "duplicate" }]
      }
    ];
    const ledger = buildLedgerFromNights(nights);
    expect(ledger.shippedOrder).toEqual(["R6e"]);
    expect(ledger.shipped.R6e).toMatchObject({
      prUrl: "https://github.com/x/y/pull/9",
      prNumber: 9,
      branch: "night/r6e",
      testCount: 12,
      costUsd: 2.5,
      sonarGate: "OK",
      night: "2025-01-01"
    });
    expect(ledger.failures.R6d).toBe(2);
    expect(ledger.lastFailureReason.R6d).toBe("still failing");
    expect(ledger.blocked.R6d).toBe("still failing");
    expect(eventsSpendUsd(nights[0]?.events ?? [])).toBe(1.75);
    expect(itemSpendUsd(nights[0]?.events ?? [], "R6d")).toBe(1.75);
    expect(itemSpendUsd(nights[0]?.events ?? [], "R6e")).toBe(0);
  });

  it("handles ship failure counting and default fallback fields", () => {
    const ledger = buildLedgerFromNights([
      {
        night: "2025-01-03",
        events: [
          { ts: "t", step: "ship", item: "X", outcome: "failed" },
          { ts: "t", step: "ship", item: "Y", outcome: "shipped" }
        ]
      }
    ]);
    expect(ledger.failures.X).toBe(1);
    expect(ledger.lastFailureReason.X).toBe("verification failed");
    expect(ledger.shipped.Y?.branch).toBe("night/y");
    expect(ledger.shipped.Y?.prUrl).toBeNull();
  });

  it("counts failed, timed_out and request_cap builds as item failures", () => {
    const ledger = buildLedgerFromNights([
      {
        night: "2025-01-04",
        events: [
          { ts: "t", step: "build", item: "A", outcome: "failed", reason: "error: boom" },
          { ts: "t", step: "build", item: "B", outcome: "timed_out" },
          { ts: "t", step: "build", item: "C", outcome: "request_cap" },
          { ts: "t", step: "build", item: "D", outcome: "succeeded" }
        ]
      }
    ]);
    expect(ledger.failures).toEqual({ A: 1, B: 1, C: 1 });
    expect(ledger.lastFailureReason.A).toBe("error: boom");
    expect(ledger.lastFailureReason.B).toBe("build failed");
  });

  it("parses JSONL and ignores blank or torn lines", () => {
    expect(
      parseEventsJsonl('{"ts":"1","step":"pick","item":null,"outcome":"picked"}\n\nnot-json\n[1,2]\n')
    ).toEqual([{ ts: "1", step: "pick", item: null, outcome: "picked" }]);
  });
});
