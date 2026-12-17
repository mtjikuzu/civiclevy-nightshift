import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Ledger, NightEvent, ShippedEntry } from "./types.js";

export function emptyLedger(): Ledger {
  return { shipped: {}, shippedOrder: [], failures: {}, lastFailureReason: {}, blocked: {} };
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

const BUILD_FAILURE_OUTCOMES = new Set(["failed", "timed_out", "request_cap", "cancelled"]);

/** True for an event that records a failed item attempt. */
export function isItemFailureEvent(event: { step: string; outcome: string }): boolean {
  if (event.step === "build") return BUILD_FAILURE_OUTCOMES.has(event.outcome);
  if (event.step === "gate" || event.step === "ship") return event.outcome === "failed";
  return false;
}

export function applyEvent(ledger: Ledger, event: NightEvent, night: string): void {
  const item = event.item;
  if (!item) return;
  if (event.step === "ship" && event.outcome === "shipped") {
    const entry: ShippedEntry = {
      item,
      prUrl: typeof event.prUrl === "string" ? event.prUrl : null,
      branch: asString(event.branch, `night/${item.toLowerCase()}`),
      night,
      prNumber: typeof event.prNumber === "number" ? event.prNumber : null,
      testCount: asNumber(event.testCount),
      costUsd: asNumber(event.itemCostUsd),
      sonarGate: typeof event.sonarGate === "string" ? event.sonarGate : null
    };
    if (!(item in ledger.shipped)) {
      ledger.shipped[item] = entry;
      ledger.shippedOrder.push(item);
    }
  } else if (isItemFailureEvent(event)) {
    ledger.failures[item] = (ledger.failures[item] ?? 0) + 1;
    const fallback = event.step === "build" ? "build failed" : "verification failed";
    ledger.lastFailureReason[item] = asString(event.reason, fallback);
  } else if (event.outcome === "blocked") {
    ledger.blocked[item] = asString(event.reason, ledger.lastFailureReason[item] ?? "failed twice");
  }
}

export function buildLedgerFromNights(nights: readonly { night: string; events: readonly NightEvent[] }[]): Ledger {
  const ledger = emptyLedger();
  for (const night of nights) {
    for (const event of night.events) {
      applyEvent(ledger, event, night.night);
    }
  }
  return ledger;
}

export function parseEventsJsonl(text: string): NightEvent[] {
  const events: NightEvent[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        events.push(parsed as NightEvent);
      }
    } catch {
      // Ignore a torn trailing line left by a hard kill; the log stays append-only.
    }
  }
  return events;
}

/** Total known cost of one item from the night log (plan plus every build attempt). */
export function itemSpendUsd(events: readonly NightEvent[], itemId: string): number {
  let total = 0;
  for (const event of events) {
    if (event.item !== itemId) continue;
    if (typeof event.costUsd === "number" && Number.isFinite(event.costUsd)) total += event.costUsd;
  }
  return Math.round(total * 1_000_000) / 1_000_000;
}

/** Total cost of a set of log events: every event carrying a numeric `costUsd`. */
export function eventsSpendUsd(events: readonly NightEvent[]): number {
  let total = 0;
  for (const event of events) {
    if (typeof event.costUsd === "number" && Number.isFinite(event.costUsd)) {
      total += event.costUsd;
    }
  }
  return Math.round(total * 1_000_000) / 1_000_000;
}

export interface NightLogEvents {
  night: string;
  events: NightEvent[];
}

/** Reads every `runs/<night>/events.jsonl` ledger file in chronological order. */
export async function readAllEvents(runsDir: string): Promise<NightLogEvents[]> {
  let entries: string[];
  try {
    entries = await readdir(runsDir);
  } catch {
    return [];
  }
  const nights = entries.filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort((a, b) => a.localeCompare(b));
  const result: NightLogEvents[] = [];
  for (const night of nights) {
    try {
      const text = await readFile(join(runsDir, night, "events.jsonl"), "utf8");
      result.push({ night, events: parseEventsJsonl(text) });
    } catch {
      // A night directory without an events file contributes nothing.
    }
  }
  return result;
}
