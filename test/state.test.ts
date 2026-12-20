import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PidLockError,
  acquirePidfile,
  writeFileAtomic
} from "../src/state.js";
import { withTempDir } from "./helpers.js";

describe("atomic state files", () => {
  it("writes atomically and replaces an existing file without leaving temp files", async () => {
    await withTempDir(async (dir) => {
      const file = join(dir, "state", "migrations.json");
      await writeFileAtomic(file, "old");
      await writeFileAtomic(file, "new");
      expect(await readFile(file, "utf8")).toBe("new");
      expect(await readdir(dirname(file))).toEqual(["migrations.json"]);
    });
  });

  it("removes the temp file when rename fails", async () => {
    await withTempDir(async (dir) => {
      const target = join(dir, "target");
      await mkdir(target);
      await expect(writeFileAtomic(target, "content")).rejects.toThrow();
      const entries = await readdir(dir);
      expect(entries).toEqual(["target"]);
    });
  });
});

describe("pidfile", () => {
  it("allows only one simultaneous crew or day catch-up to claim the pidfile", async () => {
    await withTempDir(async (dir) => {
      const pidFile = join(dir, "state", "crew.pid");
      const attempts = await Promise.allSettled([1, 2].map((pid) =>
        acquirePidfile({ pidFile, pid, isAlive: () => true })));
      expect(attempts.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
      expect(attempts.find((entry) => entry.status === "rejected")?.reason).toBeInstanceOf(PidLockError);
    });
  });

  it("acquires, refuses a concurrent live crew, and releases", async () => {
    await withTempDir(async (dir) => {
      const pidFile = join(dir, "state", "crew.pid");
      const handle = await acquirePidfile({ pidFile, pid: 100, isAlive: () => false });
      expect((await readFile(pidFile, "utf8")).trim()).toBe("100");
      await expect(acquirePidfile({ pidFile, pid: 200, isAlive: (pid) => pid === 100 })).rejects.toThrow(
        PidLockError
      );
      await handle.release();
      await expect(readFile(pidFile, "utf8")).rejects.toThrow();
      // releasing twice is safe
      await handle.release();
    });
  });

  it("replaces a stale or malformed pidfile", async () => {
    await withTempDir(async (dir) => {
      const pidFile = join(dir, "crew.pid");
      await writeFile(pidFile, "999\n", "utf8");
      const handle = await acquirePidfile({ pidFile, pid: 5, isAlive: () => false });
      expect((await readFile(pidFile, "utf8")).trim()).toBe("5");
      await handle.release();

      await writeFile(pidFile, "nonsense\n", "utf8");
      const second = await acquirePidfile({ pidFile, pid: 6, isAlive: () => true });
      expect((await readFile(pidFile, "utf8")).trim()).toBe("6");
      // release does not remove a pidfile owned by another pid
      await writeFile(pidFile, "777\n", "utf8");
      await second.release();
      expect((await readFile(pidFile, "utf8")).trim()).toBe("777");
    });
  });

  it("detects a live process with the default liveness check", async () => {
    await withTempDir(async (dir) => {
      const pidFile = join(dir, "crew.pid");
      await writeFile(pidFile, `${process.pid}\n`, "utf8");
      await expect(acquirePidfile({ pidFile, pid: process.pid + 1 })).rejects.toThrow(PidLockError);
    });
  });
});
