import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CrewConfig } from "./types.js";

export const DEFAULT_CONFIG: CrewConfig = {
  productRepo: "/home/night/work/civiclevy",
  worktreeRoot: "~/night/worktrees",
  sharedInfrastructure: [],
  hotPaths: [
    "cmd/civiclevy/main.go",
    "internal/api/api.go",
    "internal/server/server.go",
    "internal/httproute/httproute.go",
    "internal/registration/handler.go",
    "internal/store/migrations/",
    "internal/store/store_test.go",
    "internal/registration/service.go"
  ],
  itemPaths: {},
  completedItems: [],
  models: {
    plan: "deepseek-v4-flash",
    report: "deepseek-v4-flash",
    baseUrl: "https://api.deepseek.com"
  },
  budgets: {
    nightlyUsd: 6,
    planRunUsd: 0.25,
    reportRunUsd: 0.25
  },
  timeouts: {
    tirionSeconds: 2700,
    commandSeconds: 1800
  },
  patrolIntervalMinutes: 10,
  defaultHours: 8,
  maxItemFailures: 2,
  tirionMaxModelRequests: 250
};

function asRecord(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Config field ${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function readString(source: Record<string, unknown>, key: string, fallback: string): string {
  const value = source[key];
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Config field ${key} must be a non-empty string`);
  }
  return value;
}

function readPositiveNumber(source: Record<string, unknown>, key: string, fallback: number): number {
  const value = source[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Config field ${key} must be a positive number`);
  }
  return value;
}

function readPositiveInteger(source: Record<string, unknown>, key: string, fallback: number): number {
  const value = source[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`Config field ${key} must be a positive integer`);
  }
  return value;
}

function stringList(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.trim())) {
    throw new Error(`Config field ${key} must be an array of non-empty strings`);
  }
  return value.map((entry: string) => entry.trim());
}

/** Parses a config object over the built-in defaults, rejecting malformed fields. */
export function parseConfig(raw: unknown): CrewConfig {
  const source = asRecord(raw, "root");
  const models = source.models === undefined ? {} : asRecord(source.models, "models");
  const budgets = source.budgets === undefined ? {} : asRecord(source.budgets, "budgets");
  const timeouts = source.timeouts === undefined ? {} : asRecord(source.timeouts, "timeouts");

  const paths = asRecord(source.itemPaths === undefined ? {} : source.itemPaths, "itemPaths");
  const list = (key: "hotPaths" | "sharedInfrastructure" | "completedItems") =>
    stringList(source[key] === undefined ? DEFAULT_CONFIG[key] : source[key], key);

  return {
    productRepo: readString(source, "productRepo", DEFAULT_CONFIG.productRepo),
    worktreeRoot: readString(source, "worktreeRoot", DEFAULT_CONFIG.worktreeRoot),
    completedItems: list("completedItems"),
    sharedInfrastructure: list("sharedInfrastructure"),
    hotPaths: list("hotPaths"),
    itemPaths: Object.fromEntries(Object.entries(paths).map(([id, value]) => [id, stringList(value, id)])),
    models: {
      plan: readString(models, "plan", DEFAULT_CONFIG.models.plan),
      report: readString(models, "report", DEFAULT_CONFIG.models.report),
      baseUrl: readString(models, "baseUrl", DEFAULT_CONFIG.models.baseUrl)
    },
    budgets: {
      nightlyUsd: readPositiveNumber(budgets, "nightlyUsd", DEFAULT_CONFIG.budgets.nightlyUsd),
      planRunUsd: readPositiveNumber(budgets, "planRunUsd", DEFAULT_CONFIG.budgets.planRunUsd),
      reportRunUsd: readPositiveNumber(budgets, "reportRunUsd", DEFAULT_CONFIG.budgets.reportRunUsd)
    },
    timeouts: {
      tirionSeconds: readPositiveNumber(timeouts, "tirionSeconds", DEFAULT_CONFIG.timeouts.tirionSeconds),
      commandSeconds: readPositiveNumber(timeouts, "commandSeconds", DEFAULT_CONFIG.timeouts.commandSeconds)
    },
    patrolIntervalMinutes: readPositiveNumber(
      source,
      "patrolIntervalMinutes",
      DEFAULT_CONFIG.patrolIntervalMinutes
    ),
    defaultHours: readPositiveNumber(source, "defaultHours", DEFAULT_CONFIG.defaultHours),
    maxItemFailures: readPositiveNumber(source, "maxItemFailures", DEFAULT_CONFIG.maxItemFailures),
    tirionMaxModelRequests: readPositiveInteger(
      source,
      "tirionMaxModelRequests",
      DEFAULT_CONFIG.tirionMaxModelRequests
    )
  };
}

export async function loadConfig(filePath: string): Promise<CrewConfig> {
  const text = await readFile(filePath, "utf8");
  return parseConfig(JSON.parse(text) as unknown);
}

export function expandHome(inputPath: string, home: string = homedir()): string {
  if (inputPath === "~") return home;
  if (inputPath.startsWith("~/")) return join(home, inputPath.slice(2));
  return inputPath;
}
