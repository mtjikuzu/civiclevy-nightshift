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
    private readonly clock: Clock,
    private readonly sequence?: number
  ) {}

  /** Repeatable workflow tools share an audit slot if interrupted between append and journal commit. */
  forStep(sequence: number): NightLog {
    return new NightLog(this.filePath, this.redactor, this.clock, sequence);
  }

  async append(entry: NightLogEntry): Promise<NightEvent> {
    const { step, item, outcome, ...rest } = entry;
    const text = await this.readText();
    if (this.sequence !== undefined) {
      const saved = parseEventsJsonl(text).find((event) => event.sequence === this.sequence &&
        event.step === step && event.item === item && event.outcome === outcome);
      if (saved) return saved;
      rest.sequence = this.sequence;
    }
    const raw: NightEvent = {
      ts: formatCatIso(this.clock.now()),
      step,
      item,
      outcome,
      ...rest
    };
    const event = this.redactor.redactValue(raw);
    await mkdir(dirname(this.filePath), { recursive: true });
    // A kill can leave a partial line. Keep it separate from the recovery event.
    const separator = text && !text.endsWith("\n") ? "\n" : "";
    await appendFile(this.filePath, `${separator}${JSON.stringify(event)}\n`, "utf8");
    return event;
  }

  private async readText(): Promise<string> {
    try {
      return await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  async read(): Promise<NightEvent[]> {
    return parseEventsJsonl(await this.readText());
  }

  async heartbeat(item: string | null, extra: Record<string, unknown> = {}): Promise<NightEvent> {
    return this.append({ step: "heartbeat", item, outcome: "ok", ...extra });
  }
}
