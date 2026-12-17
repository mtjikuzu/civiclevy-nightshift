import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { formatCatIso, type Clock } from "./clock.js";
import { parseEventsJsonl } from "./ledger.js";
import type { Redactor } from "./redact.js";
import type { NightEvent } from "./types.js";

export interface NightLogEntry {
  step: string;
  item: string | null;
  outcome: string;
  [key: string]: unknown;
}

/**
 * Append-only JSONL night log. Every line carries timestamp, step, item and
 * outcome, and is redacted before it reaches disk.
 */
export class NightLog {
  constructor(
    readonly filePath: string,
    private readonly redactor: Redactor,
    private readonly clock: Clock
  ) {}

  async append(entry: NightLogEntry): Promise<NightEvent> {
    const { step, item, outcome, ...rest } = entry;
    const raw: NightEvent = {
      ts: formatCatIso(this.clock.now()),
      step,
      item,
      outcome,
      ...rest
    };
    const event = this.redactor.redactValue(raw);
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(event)}\n`, "utf8");
    return event;
  }

  async read(): Promise<NightEvent[]> {
    try {
      const text = await readFile(this.filePath, "utf8");
      return parseEventsJsonl(text);
    } catch {
      return [];
    }
  }

  async heartbeat(item: string | null, extra: Record<string, unknown> = {}): Promise<NightEvent> {
    return this.append({ step: "heartbeat", item, outcome: "ok", ...extra });
  }
}
