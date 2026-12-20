import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NightLog } from "../src/night-log.js";
import { createRedactor } from "../src/redact.js";
import { FakeClock, withTempDir } from "./helpers.js";

describe("night log", () => {
  it("appends redacted JSONL lines carrying timestamp, step, item and outcome", async () => {
    await withTempDir(async (dir) => {
      const file = join(dir, "runs", "2025-05-01", "events.jsonl");
      const clock = new FakeClock(new Date("2025-05-01T22:00:00.000Z"));
      const log = new NightLog(file, createRedactor({ knownSecrets: ["supersecretvalue"] }), clock);
      expect(await log.read()).toEqual([]);
      const event = await log.append({
        step: "build",
        item: "R6d",
        outcome: "failed",
        excerpt: "upstream said supersecretvalue and sk-abcdefghijklmnop"
      });
      expect(event.ts).toBe("2025-05-02T00:00:00.000+02:00");
      expect(event.step).toBe("build");
      expect(event.item).toBe("R6d");
      expect(event.outcome).toBe("failed");
      expect(String(event.excerpt)).toContain("[REDACTED]");
      expect(String(event.excerpt)).not.toContain("supersecretvalue");

      const heartbeat = await log.heartbeat(null, { spendUsd: 1 });
      expect(heartbeat).toMatchObject({ step: "heartbeat", item: null, outcome: "ok", spendUsd: 1 });
      const raw = await readFile(file, "utf8");
      expect(raw.trim().split("\n")).toHaveLength(2);
      expect(raw).not.toContain("supersecretvalue");
      expect(await log.read()).toHaveLength(2);
    });
  });

  it("ignores a torn trailing line when reading", async () => {
    await withTempDir(async (dir) => {
      const file = join(dir, "events.jsonl");
      await writeFile(
        file,
        '{"ts":"1","step":"pick","item":null,"outcome":"picked"}\n{"ts":"2","step":',
        "utf8"
      );
      const log = new NightLog(file, createRedactor(), new FakeClock(new Date()));
      expect(await log.read()).toHaveLength(1);
      const review = await log.append({ step: "build", item: "R6d", outcome: "deferred" });
      expect((await log.read()).at(-1)).toEqual(review);
    });
  });
});

it("deduplicates replayed audit entries without masking later cycles", async () => {
  await withTempDir(async (dir) => {
    const log = new NightLog(join(dir, "events.jsonl"), createRedactor(), new FakeClock(new Date()));
    const event = { step: "plan", item: "R6d", outcome: "agent", costUsd: 0.1 };
    const first = await log.forStep(10).append(event);
    expect(await log.forStep(10).append(event)).toEqual(first);
    await log.forStep(11).append(event);
    expect(await log.read()).toHaveLength(2);
  });
});
