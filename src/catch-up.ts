import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { CommandResult } from "./command.js";
import type { CrewDependencies } from "./crew.js";
import { eventsSpendUsd, readAllEvents } from "./ledger.js";
import { releaseMigration, reservations } from "./migration.js";
import type { NightLog } from "./night-log.js";
import { runFixRound } from "./post-ship.js";
import { buildRetryPrompt } from "./task-template.js";
import type { BacklogItem, CheckResult } from "./types.js";
import { verifyWorktree } from "./verify.js";

interface Context {
  deps: CrewDependencies;
  backlog: BacklogItem[];
  log: NightLog;
  runDir: string;
}

interface Pull {
  number: number;
  headRefName: string;
  headRefOid: string;
  state: string;
  isCrossRepository: boolean;
  closedAt: string | null;
  createdAt: string;
}

function output(result: CommandResult, action: string): string {
  if (result.exitCode !== 0) {
    throw new Error(`${action} failed: ${(result.stderr || result.stdout || result.exitCode.toString()).slice(0, 500)}`);
  }
  return result.stdout.trim();
}

function git(deps: CrewDependencies, path: string, ...args: string[]) {
  return deps.runner.run({
    command: "git", args: ["-C", path, ...args], timeoutMs: deps.config.timeouts.commandSeconds * 1000
  });
}

async function checkedGit(deps: CrewDependencies, path: string, ...args: string[]) {
  return output(await git(deps, path, ...args), "git " + args[0]);
}

async function gh(deps: CrewDependencies, ...args: string[]) {
  const result = await deps.runner.run({
    command: "gh", args: ["pr", ...args], cwd: deps.paths.productRepo, timeoutMs: deps.config.timeouts.commandSeconds * 1000
  });
  return JSON.parse(output(result, "gh pr " + args[0]));
}

function itemFor(ctx: Context, pull: Pull): BacklogItem {
  const slug = pull.headRefName.split("/")[1];
  return ctx.backlog.find((item) => item.id.toLowerCase() === slug.toLowerCase()) ?? {
    id: slug[0].toUpperCase() + slug.slice(1), title: pull.headRefName, source: "roadmap",
    description: "", dependencies: [], cases: [], estimateMinutes: null, order: 0
  };
}

async function failedChecks(ctx: Context, path: string, item: BacklogItem) {
  const { runner, clock, config } = ctx.deps;
  const verify = await verifyWorktree({
    runner, clock, item, worktreePath: path, commandTimeoutMs: config.timeouts.commandSeconds * 1000
  });
  return verify.checks.filter((check) => !check.passed);
}

async function mergeAndCheck(ctx: Context, path: string, item: BacklogItem): Promise<CheckResult[]> {
  const merge = await git(ctx.deps, path, "merge", "--no-edit", "origin/main");
  if (merge.exitCode === 0) return failedChecks(ctx, path, item);
  const conflicts = await checkedGit(ctx.deps, path, "diff", "--name-only", "--diff-filter=U");
  if (!conflicts) output(merge, "git merge");
  return [{ name: "merge conflict", passed: false, excerpt: conflicts }];
}

async function fix(ctx: Context, path: string, item: BacklogItem, failures: CheckResult[], key: string) {
  const { deps, log, runDir } = ctx;
  const history = await readAllEvents(deps.paths.runsDir);
  if (history.some(({ events }) => events.some((event) => event.step === "catch-up-fix" && event.key === key))) {
    throw new Error("Already attempted one fix for this branch and main revision");
  }
  if (eventsSpendUsd(await log.read()) >= deps.config.budgets.nightlyUsd) throw new Error("Nightly spend cap reached");
  const prompt = `Resolve the origin/main merge in this worktree. Preserve both items. Leave all changes uncommitted.
Do not commit, push, rebase, switch branches, abort the merge or change project checks.
${buildRetryPrompt(item, failures)}`;
  await log.append({ step: "catch-up-fix", item: item.id, key, outcome: "started", failedChecks: failures });
  const build = await runFixRound(deps, {
    worktreePath: path, runDir, name: `${item.id}-catch-up-${randomUUID()}`, prompt
  });
  await log.append({
    step: "catch-up-fix", item: item.id, key, outcome: build.status, costKnown: build.costKnown,
    costUsd: build.costKnown ? build.costUsd : undefined
  });
  if (build.status !== "succeeded") throw new Error(build.excerpt || "Tirion fix failed");
  await checkedGit(deps, path, "add", "-A");
  await checkedGit(deps, path, "diff", "--cached", "--check");
  await checkedGit(deps, path, "commit", "-m", `Resolve origin/main catch-up for ${item.id}`);
  const remaining = await failedChecks(ctx, path, item);
  if (remaining.length) throw new Error(remaining.map((check) => `${check.name}: ${check.excerpt}`).join("\n"));
}

async function pushVerified(deps: CrewDependencies, path: string, pull: Pull, main: string) {
  await checkedGit(deps, path, "merge-base", "--is-ancestor", main, "HEAD");
  await checkedGit(deps, path, "merge-base", "--is-ancestor", pull.headRefOid, "HEAD");
  const latest = await gh(deps, "view", String(pull.number), "--json", "state,headRefOid");
  if (latest.state !== "OPEN" || latest.headRefOid !== pull.headRefOid) {
    throw new Error("Branch changed or pull request closed during verification");
  }
  await checkedGit(deps, path, "push", "origin", `HEAD:refs/heads/${pull.headRefName}`);
}

async function isCurrent(deps: CrewDependencies, pull: Pull, main: string) {
  const ancestor = await git(deps, deps.paths.productRepo, "merge-base", "--is-ancestor", main, pull.headRefOid);
  if (ancestor.exitCode === 1) return false;
  output(ancestor, "git merge-base");
  return true;
}

export interface CatchUpJob {
  pull: Pull;
  main: string;
  itemId: string;
}

export async function catchUpOne(ctx: Context, { pull, main }: CatchUpJob) {
  const { deps, log } = ctx;
  const item = itemFor(ctx, pull);
  const path = join(deps.paths.worktreeRoot, "catch-up-" + randomUUID());
  const repo = deps.paths.productRepo;
  const started = deps.clock.now().getTime();
  let trigger = "clean";
  let outcome = "current";
  let reason: string | undefined;
  try {
    if (!await isCurrent(deps, pull, main)) {
      await checkedGit(deps, repo, "worktree", "add", "--detach", path, pull.headRefOid);
      try {
        const failures = await mergeAndCheck(ctx, path, item);
        if (failures.length) {
          trigger = failures.map((check) => check.name).join(", ");
          await fix(ctx, path, item, failures, `${pull.number}/${pull.headRefOid}/${main}`);
        }
        await pushVerified(deps, path, pull, main);
        outcome = "pushed";
      } finally {
        await checkedGit(deps, repo, "worktree", "remove", "--force", path);
      }
    }
  } catch (error) {
    outcome = "failed";
    reason = String(error);
  }
  return log.append({
    step: "catch-up", item: item.id, branch: pull.headRefName, outcome, trigger, reason,
    durationMs: deps.clock.now().getTime() - started
  });
}

async function listPulls(deps: CrewDependencies): Promise<Pull[]> {
  // gh paginates up to the requested limit. Never drop an older, still-open branch.
  for (let limit = 1000; ; limit *= 2) {
    const pulls: Pull[] = await gh(deps, "list", "--state", "all", "--base", "main", "--limit", String(limit),
      "--json", "number,headRefName,headRefOid,state,isCrossRepository,closedAt,createdAt");
    if (!Array.isArray(pulls)) throw new Error("Invalid pull request list");
    if (pulls.length < limit) {
      return pulls.filter((pull) => !pull.isCrossRepository && /^(night|crew)\/[a-z0-9][a-z0-9_-]*$/i.test(pull.headRefName));
    }
  }
}

async function releaseClosed(ctx: Context, crew: Pull[]) {
  const live = await reservations(ctx.deps);
  for (const pull of crew) {
    if (!pull.closedAt || pull.state === "OPEN") continue;
    const id = itemFor(ctx, pull).id;
    if (live.some((row) => row.item.toLowerCase() === id.toLowerCase())) {
      await releaseMigration(ctx.deps, id, pull.closedAt);
    }
  }
}

async function observe(ctx: Context, manual: boolean) {
  const { deps } = ctx;
  const crew = await listPulls(deps);
  const open = crew.filter((pull) => pull.state === "OPEN");
  const merged = crew.filter((pull) => pull.state === "MERGED");
  const history = (await readAllEvents(deps.paths.runsDir)).flatMap((night) => night.events);
  const observations = history.filter((event) => event.step === "siblings");
  const seen = new Set(observations.flatMap((event) => event.merged));
  const fresh = merged.filter((pull) => !seen.has(pull.number));
  // Ignore historical merges on first use unless a sibling was already open at merge time.
  const siblingMerged = fresh.some((pull) =>
    observations.length > 0 || open.some((other) => other.createdAt <= (pull.closedAt ?? "")));
  const jobs: CatchUpJob[] = [];
  const shouldCatchUp = open.length > 0 && (manual || siblingMerged);
  // Publish the new main ref before freeing a merged number. A concurrent
  // reservation may have fetched the previous tip and still be waiting for the lock.
  if (shouldCatchUp || fresh.length) await checkedGit(deps, deps.paths.productRepo, "fetch", "origin");
  await releaseClosed(ctx, crew);
  if (shouldCatchUp) {
    const main = await checkedGit(deps, deps.paths.productRepo, "rev-parse", "origin/main");
    for (const pull of open) jobs.push({ pull, main, itemId: itemFor(ctx, pull).id });
  }
  return {
    available: true,
    inFlight: open.map((pull) => itemFor(ctx, pull).id),
    merged: merged.map((pull) => itemFor(ctx, pull).id),
    changed: fresh.length > 0,
    jobs,
    observed: fresh.length || !observations.length ? fresh.map((pull) => pull.number) : undefined
  };
}

export async function discoverCrew(ctx: Context, manual = false) {
  try {
    return await observe(ctx, manual);
  } catch (error) {
    const event = await ctx.log.append({ step: "catch-up", item: null, outcome: "failed", reason: String(error) });
    return { available: false, inFlight: [], merged: [], changed: false, jobs: [], observed: undefined, event };
  }
}

export async function recordObservation(ctx: Context, merged?: number[]) {
  if (merged) await ctx.log.append({ step: "siblings", item: null, outcome: "observed", merged });
}

/** The daytime command runs the same jobs directly, under the crew pidfile. */
export async function syncCrew(ctx: Context, manual = false) {
  const siblings = await discoverCrew(ctx, manual);
  const outcomes = [];
  if ("event" in siblings) outcomes.push(siblings.event);
  for (const job of siblings.jobs) outcomes.push(await catchUpOne(ctx, job));
  await recordObservation(ctx, siblings.observed);
  return { ...siblings, outcomes };
}
