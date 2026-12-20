import { join } from "node:path";
import { systemClock, systemSleeper } from "./clock.js";
import { createNodeCommandRunner } from "./command.js";
import { expandHome, loadConfig } from "./config.js";
import { createCrewPaths, createCrewRedactor, runCrewNight } from "./crew.js";
import { runDayCommand } from "./day.js";
import { runDryRun } from "./dry-run.js";
import { createOmegaSubagentCommandRunner } from "./omega-subagent.js";
import { createFetchJson, createSonarService } from "./sonar.js";

interface CliOptions {
  dryRun: boolean;
  hours?: number;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg === "--hours") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--hours requires a number");
      options.hours = Number.parseFloat(value);
      index += 1;
      continue;
    }
    if (arg.startsWith("--hours=")) {
      options.hours = Number.parseFloat(arg.slice("--hours=".length));
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const day = args.length > 0 && !args[0].startsWith("-");
  const options = parseArgs(day ? [] : args);
  const repoRoot = process.cwd();
  const config = await loadConfig(join(repoRoot, "config", "crew.json"));
  const env = process.env;

  if (options.dryRun) {
    await runDryRun({
      hours: options.hours,
      config,
      productRepo: config.productRepo,
      fallbackDir: join(repoRoot, ".ref", "product")
    });
    return;
  }

  const worktreeRoot = expandHome(config.worktreeRoot);
  const paths = createCrewPaths({
    repoRoot,
    productRepo: config.productRepo,
    worktreeRoot
  });
  const deps = {
    config,
    paths,
    clock: systemClock,
    sleeper: systemSleeper,
    runner: createNodeCommandRunner(),
    tirionRunner: createOmegaSubagentCommandRunner(),
    sonar: createSonarService({ fetchJson: createFetchJson() }),
    redactor: createCrewRedactor(env),
    env,
    pid: process.pid
  };
  if (day) {
    process.exitCode = await runDayCommand(deps, args);
    return;
  }
  const result = await runCrewNight(
    deps,
    options.hours !== undefined ? { hours: options.hours } : {}
  );
  process.exitCode = result.exitCode;
}

try {
  await main();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`crew: ${message}\n`);
  process.exitCode = 1;
}
