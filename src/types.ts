export const NIGHT_STEPS = [
  "pick",
  "plan",
  "build",
  "verify",
  "gate",
  "ship",
  "patrol",
  "report",
  "done"
] as const;

export type NightStep = (typeof NIGHT_STEPS)[number];

export interface BacklogItem {
  id: string;
  title: string;
  source: "build-pack" | "roadmap";
  estimateMinutes: number | null;
  dependencies: string[];
  description: string;
  cases: string[];
  order: number;
}

export interface CrewConfig {
  productRepo: string;
  worktreeRoot: string;
  completedItems: string[];
  sharedInfrastructure: string[];
  hotPaths: string[];
  itemPaths: Record<string, string[]>;
  models: {
    plan: string;
    report: string;
    baseUrl: string;
  };
  budgets: {
    nightlyUsd: number;
    planRunUsd: number;
    reportRunUsd: number;
  };
  timeouts: {
    tirionSeconds: number;
    commandSeconds: number;
  };
  patrolIntervalMinutes: number;
  defaultHours: number;
  maxItemFailures: number;
  tirionMaxModelRequests: number;
}

export interface NightEvent {
  ts: string;
  step: string;
  item: string | null;
  outcome: string;
  [key: string]: unknown;
}

export interface ShippedEntry {
  item: string;
  prUrl: string | null;
  branch: string;
  night: string;
  prNumber: number | null;
  testCount: number;
  costUsd: number;
  sonarGate: string | null;
}

export interface Ledger {
  shipped: Record<string, ShippedEntry>;
  shippedOrder: string[];
  failures: Record<string, number>;
  lastFailureReason: Record<string, string>;
  blocked: Record<string, string>;
}

export interface CheckResult {
  name: string;
  passed: boolean;
  excerpt: string;
}

export interface VerifyResult {
  passed: boolean;
  checks: CheckResult[];
  testCount: number;
  durationMs: number;
}

export interface BuildResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  exitCode: number;
  costUsd: number;
  costKnown: boolean;
  outcomeStatus: string;
  exitClassification: string;
  toolCalls: unknown;
  finalText: string;
  excerpt: string;
  durationMs: number;
  requestCapReached: boolean;
  maxModelRequests: number;
}

export interface Checkpoint {
  night: string;
  step: NightStep;
  startedAt: string;
  updatedAt: string;
  retryCount: number;
  item?: BacklogItem;
  task?: string;
  migration?: string;
  planSource?: "agent" | "template";
  planCostUsd?: number;
  worktreePath?: string;
  worktreeCreated?: boolean;
  branch?: string;
  sessionId?: string;
  buildLaunched?: boolean;
  buildStartedAt?: string;
  taskFile?: string;
  retryPromptFile?: string;
  resultFile?: string;
  buildResult?: BuildResult;
  verify?: VerifyResult;
  patrolRanAt?: string;
  reportLogged?: boolean;
  reportSummary?: string;
  reportSource?: "agent" | "template";
  reportCostUsd?: number;
}
