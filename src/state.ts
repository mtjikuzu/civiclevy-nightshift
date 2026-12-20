import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { NIGHT_STEPS, type Checkpoint, type NightStep } from "./types.js";

export async function readCheckpoint(filePath: string): Promise<Checkpoint | null> {
  try {
    const text = await readFile(filePath, "utf8");
    const parsed = JSON.parse(text) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const checkpoint = parsed as Checkpoint;
    if (typeof checkpoint.night !== "string" || typeof checkpoint.step !== "string") return null;
    if (!NIGHT_STEPS.includes(checkpoint.step as NightStep)) return null;
    return checkpoint;
  } catch {
    return null;
  }
}

/** Writes text to a temp file beside the target, then renames it into place. */
export async function writeFileAtomic(filePath: string, text: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(tempPath, text, "utf8");
  try {
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

export async function writeCheckpoint(filePath: string, checkpoint: Checkpoint): Promise<void> {
  await writeFileAtomic(filePath, `${JSON.stringify(checkpoint, null, 2)}\n`);
}

/** Serialize short read/modify/write operations across CLI processes. Never steal a live lock. */
export async function withStateLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  const lock = path + ".lock";
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 200) throw error;
      await delay(50);
    }
  }
  try {
    return await work();
  } finally {
    await rmdir(lock);
  }
}

export interface PidfileOptions {
  pidFile: string;
  pid: number;
  isAlive?: (pid: number) => boolean;
}

export class PidLockError extends Error {
  constructor(readonly existingPid: number) {
    super(`Another crew is already running (pid ${existingPid})`);
    this.name = "PidLockError";
  }
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export interface PidfileHandle {
  release(): Promise<void>;
}

/** Refuses a second concurrent crew; a stale pidfile from a dead process is replaced. */
export async function acquirePidfile(options: PidfileOptions): Promise<PidfileHandle> {
  return withStateLock(options.pidFile, () => claimPidfile(options));
}

async function claimPidfile(options: PidfileOptions): Promise<PidfileHandle> {
  const isAlive = options.isAlive ?? defaultIsAlive;
  try {
    const existingText = await readFile(options.pidFile, "utf8");
    const existingPid = Number.parseInt(existingText.trim().split(/\s+/)[0] ?? "", 10);
    if (Number.isInteger(existingPid) && existingPid > 0 && isAlive(existingPid)) {
      throw new PidLockError(existingPid);
    }
  } catch (error) {
    if (error instanceof PidLockError) throw error;
    // Missing or unreadable pidfile: proceed and replace it.
  }
  await writeFile(options.pidFile, `${options.pid}\n`, "utf8");
  return {
    async release(): Promise<void> {
      try {
        const text = await readFile(options.pidFile, "utf8");
        if (Number.parseInt(text.trim().split(/\s+/)[0] ?? "", 10) === options.pid) {
          await unlink(options.pidFile);
        }
      } catch {
        // Already gone or replaced by another process.
      }
    }
  };
}
