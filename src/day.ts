import { join } from "node:path";
import { syncCrew } from "./catch-up.js";
import { formatNightDate } from "./clock.js";
import { resolveBacklog, type CrewDependencies } from "./crew.js";
import { releaseMigration, reserveMigration } from "./migration.js";
import { NightLog } from "./night-log.js";
import { planDispatch } from "./overlap.js";
import { writeReportFiles } from "./report.js";
import { acquirePidfile } from "./state.js";

async function catchUp(deps: CrewDependencies, print: (line: string) => void) {
  const { paths, clock } = deps;
  const night = formatNightDate(clock.now());
  const runDir = join(paths.runsDir, night);
  const log = new NightLog(join(runDir, "events.jsonl"), deps.redactor, clock);
  const handle = await acquirePidfile({ pidFile: paths.pidFile, pid: deps.pid ?? process.pid });
  try {
    const backlog = await resolveBacklog(deps, paths);
    const { outcomes } = await syncCrew({ deps, log, runDir, backlog }, true);
    const events = await log.read();
    const summary = events.find((event) => event.step === "report" && typeof event.summary === "string")?.summary;
    await writeReportFiles({
      reportDir: runDir, night, events, summary: typeof summary === "string" ? summary : null
    });
    print(JSON.stringify(outcomes, null, 2));
    return outcomes.some((event) => event.outcome === "failed") ? 1 : 0;
  } finally {
    await handle.release();
  }
}

export async function runDayCommand(deps: CrewDependencies, [command, ...ids]: string[], print = console.log) {
  if (command === "catch-up" && !ids.length) return catchUp(deps, print);
  if (command === "reserve-migration" && ids.length === 1) {
    print(await reserveMigration(deps, ids[0]));
  } else if (command === "release-migration" && ids.length === 1) {
    await releaseMigration(deps, ids[0]);
  } else if (command === "overlap" && ids.length) {
    const plan = planDispatch(ids, await resolveBacklog(deps, deps.paths), deps.config);
    for (const { id, batch, reason } of plan) print(`Batch ${batch}  ${id}  ${reason}`);
  } else {
    throw new Error("Expected reserve-migration ID, release-migration ID, overlap ID... or catch-up");
  }
  return 0;
}
