import { describe, expect, it } from "vitest";
import {
  CAT_OFFSET,
  catIsoFromTimestamp,
  computeClockOut,
  formatCatIso,
  formatNightDate,
  systemClock,
  systemSleeper
} from "../src/clock.js";

describe("clock and clock-out", () => {
  it("formats the local night date", () => {
    expect(formatNightDate(new Date(2025, 0, 5, 23, 59))).toBe("2025-01-05");
    expect(formatNightDate(new Date(2025, 11, 31, 0, 1))).toBe("2025-12-31");
  });

  it("prefers explicit hours over NIGHT_UNTIL", () => {
    const now = new Date("2025-05-01T22:00:00.000Z");
    const result = computeClockOut({
      now,
      env: { NIGHT_UNTIL: "2025-05-02T06:00:00.000Z" },
      hours: 0.01,
      defaultHours: 8
    });
    expect(result.getTime() - now.getTime()).toBe(36_000);
  });

  it("uses NIGHT_UNTIL when hours is absent", () => {
    const now = new Date("2025-05-01T22:00:00.000Z");
    expect(
      computeClockOut({
        now,
        env: { NIGHT_UNTIL: "2025-05-02T06:00:00.000Z" },
        defaultHours: 8
      }).toISOString()
    ).toBe("2025-05-02T06:00:00.000Z");
  });

  it("falls back to defaultHours when neither is provided", () => {
    const now = new Date("2025-05-01T22:00:00.000Z");
    expect(computeClockOut({ now, env: {}, defaultHours: 2 }).toISOString()).toBe("2025-05-02T00:00:00.000Z");
  });

  it("rejects invalid hours, NIGHT_UNTIL or default hours", () => {
    const now = new Date();
    expect(() => computeClockOut({ now, hours: -1, defaultHours: 8 })).toThrow("Invalid --hours");
    expect(() => computeClockOut({ now, hours: Number.NaN, defaultHours: 8 })).toThrow("Invalid --hours");
    expect(() =>
      computeClockOut({ now, env: { NIGHT_UNTIL: "not-a-date" }, defaultHours: 8 })
    ).toThrow("Invalid NIGHT_UNTIL");
    expect(() => computeClockOut({ now, env: {}, defaultHours: -2 })).toThrow("Invalid defaultHours");
  });

  it("formats timestamps in CAT (+02:00) and normalizes existing timestamps", () => {
    expect(CAT_OFFSET).toBe("+02:00");
    expect(formatCatIso(new Date("2025-05-01T22:00:00.000Z"))).toBe("2025-05-02T00:00:00.000+02:00");
    expect(formatCatIso(new Date("2025-12-31T22:30:45.123Z"))).toBe("2026-01-01T00:30:45.123+02:00");
    expect(formatCatIso(new Date("2025-05-02T00:00:00.000+02:00"))).toBe("2025-05-02T00:00:00.000+02:00");
    expect(catIsoFromTimestamp("2025-05-01T22:00:00Z")).toBe("2025-05-02T00:00:00.000+02:00");
    expect(catIsoFromTimestamp("not-a-timestamp")).toBe("not-a-timestamp");
  });

  it("exposes system clock and sleeper", async () => {
    expect(systemClock.now()).toBeInstanceOf(Date);
    await systemSleeper.sleep(1);
  });
});
