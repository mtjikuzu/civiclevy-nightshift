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

export const CAT_TIMEZONE = "Africa/Maputo";
export const CAT_OFFSET_MINUTES = 120;
export const CAT_OFFSET = "+02:00";

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** Formats a date as ISO 8601 in CAT (Africa/Maputo, UTC+2) with the +02:00 offset. */
export function formatCatIso(date: Date): string {
  const shifted = new Date(date.getTime() + CAT_OFFSET_MINUTES * 60_000);
  const year = pad(shifted.getUTCFullYear(), 4);
  const month = pad(shifted.getUTCMonth() + 1);
  const day = pad(shifted.getUTCDate());
  const hours = pad(shifted.getUTCHours());
  const minutes = pad(shifted.getUTCMinutes());
  const seconds = pad(shifted.getUTCSeconds());
  const millis = pad(shifted.getUTCMilliseconds(), 3);
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${millis}${CAT_OFFSET}`;
}

/** Rewrites any parseable timestamp in CAT (+02:00), leaving unparseable text unchanged. */
export function catIsoFromTimestamp(timestamp: string): string {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return timestamp;
  return formatCatIso(parsed);
}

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
