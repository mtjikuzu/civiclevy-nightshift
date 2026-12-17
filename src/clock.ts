export interface Clock {
  now(): Date;
}

export interface Sleeper {
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = { now: () => new Date() };

export const systemSleeper: Sleeper = {
  sleep: (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    })
};

export function formatNightDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export interface ClockOutInput {
  now: Date;
  env?: Record<string, string | undefined>;
  hours?: number;
  defaultHours: number;
}

/**
 * Clock-out comes from an explicit `--hours` value, else the `NIGHT_UNTIL` env
 * (ISO time), else `defaultHours` from now.
 */
export function computeClockOut(input: ClockOutInput): Date {
  if (input.hours !== undefined) {
    if (!Number.isFinite(input.hours) || input.hours < 0) {
      throw new Error(`Invalid --hours value: ${String(input.hours)}`);
    }
    return new Date(input.now.getTime() + input.hours * 3_600_000);
  }
  const rawUntil = input.env?.NIGHT_UNTIL?.trim();
  if (rawUntil) {
    const parsed = new Date(rawUntil);
    if (Number.isNaN(parsed.getTime())) {
      throw new TypeError(`Invalid NIGHT_UNTIL value: ${rawUntil}`);
    }
    return parsed;
  }
  if (!Number.isFinite(input.defaultHours) || input.defaultHours < 0) {
    throw new Error(`Invalid defaultHours value: ${String(input.defaultHours)}`);
  }
  return new Date(input.now.getTime() + input.defaultHours * 3_600_000);
}
