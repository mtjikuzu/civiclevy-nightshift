import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createDeepSeekProvider, runOmegaAgentTask, type AgentProviderFactory } from "./omega-agent.js";
import type { NightEvent, CrewConfig } from "./types.js";

export interface ReportShipped {
  itemId: string;
  prUrl: string | null;
  prNumber: number | null;
  testCount: number;
  costUsd: number;
  costKnown: boolean;
  timeSeconds: number;
  sonarGate: string | null;
}

export const COST_UNAVAILABLE_REASON = "Tirion timed out or exited without a result file";

export interface ReportPatrolFinding {
  ts: string;
  testOutcome: string;
  excerpt: string;
  sonarIssueCount: number | null;
}

export interface ReportData {
  night: string;
  firstProblem: string;
  shipped: ReportShipped[];
  rolledBack: { itemId: string; reason: string }[];
  costPerItem: { itemId: string; costUsd: number; costKnown: boolean }[];
  costUnavailable: { itemId: string; reason: string }[];
  requestCaps: { itemId: string; count: number }[];
  totalCostUsd: number;
  timePerItem: { itemId: string; seconds: number }[];
  patrolFindings: ReportPatrolFinding[];
  blocked: { itemId: string; reason: string }[];
  needsYou: string[];
  testCount: number;
  eventsCount: number;
  heartbeatCount: number;
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function describeProblem(event: NightEvent): string {
  const item = typeof event.item === "string" ? ` ${event.item}` : "";
  const reason = typeof event.reason === "string" && event.reason !== "" ? `: ${event.reason}` : "";
  return `${event.step}${item} ${event.outcome}${reason}`;
}

/** Every number in the report comes from the saved night log events. */
export function buildReportData(events: readonly NightEvent[], night: string): ReportData {
  const costByItem = new Map<string, number>();
  const unknownCostItems = new Set<string>();
  const timeByItem = new Map<string, number>();
  let totalCostUsd = 0;
  let heartbeatCount = 0;
  for (const event of events) {
    if (typeof event.item === "string" && event.costKnown === false) {
      unknownCostItems.add(event.item);
    }
    if (event.step === "heartbeat" || (event.step === "patrol" && event.outcome === "heartbeat")) heartbeatCount += 1;
    if (typeof event.costUsd === "number" && Number.isFinite(event.costUsd)) {
      totalCostUsd += event.costUsd;
      if (typeof event.item === "string") {
        costByItem.set(event.item, (costByItem.get(event.item) ?? 0) + event.costUsd);
      }
    }
    if (typeof event.durationMs === "number" && Number.isFinite(event.durationMs) && typeof event.item === "string") {
      timeByItem.set(event.item, (timeByItem.get(event.item) ?? 0) + event.durationMs);
    }
  }

  const shipped: ReportShipped[] = [];
  const rolledBackReasons = new Map<string, string>();
  const blockedReasons = new Map<string, string>();
  const requestCapByItem = new Map<string, number>();
  const patrolFindings: ReportPatrolFinding[] = [];
  const sonarGateByItem = new Map<string, string>();
  for (const event of events) {
    if (typeof event.item === "string" && typeof event.sonarGate === "string") {
      sonarGateByItem.set(event.item, event.sonarGate);
    }
  }
  let firstProblem: string | null = null;

  for (const event of events) {
    const item = typeof event.item === "string" ? event.item : null;
    if (
      firstProblem === null &&
      ["failed", "error", "timed_out", "blocked", "request_cap"].includes(event.outcome)
    ) {
      firstProblem = describeProblem(event);
    }
    if (item && event.outcome === "request_cap") {
      const count =
        typeof event.maxModelRequests === "number"
          ? event.maxModelRequests
          : typeof event.count === "number"
            ? event.count
            : 0;
      if (!requestCapByItem.has(item)) requestCapByItem.set(item, count);
    }
    if (event.step === "ship" && event.outcome === "shipped" && item) {
      shipped.push({
        itemId: item,
        prUrl: typeof event.prUrl === "string" ? event.prUrl : null,
        prNumber: typeof event.prNumber === "number" ? event.prNumber : null,
        testCount: typeof event.testCount === "number" ? event.testCount : 0,
        costUsd: roundUsd(costByItem.get(item) ?? 0),
        costKnown: !unknownCostItems.has(item),
        timeSeconds: Math.round((timeByItem.get(item) ?? 0) / 1000),
        sonarGate: sonarGateByItem.get(item) ?? null
      });
    }
    if (item && (event.step === "gate" || event.step === "ship") && event.outcome === "failed") {
      rolledBackReasons.set(item, typeof event.reason === "string" ? event.reason : event.outcome);
    }
    if (item && event.outcome === "blocked") {
      blockedReasons.set(item, typeof event.reason === "string" ? event.reason : "blocked");
    }
    if (event.step === "patrol" && event.outcome === "heartbeat") {
      patrolFindings.push({
        ts: event.ts,
        testOutcome: typeof event.testOutcome === "string" ? event.testOutcome : "unknown",
        excerpt: typeof event.testExcerpt === "string" ? event.testExcerpt : "",
        sonarIssueCount: typeof event.sonarIssues === "number" ? event.sonarIssues : null
      });
    }
  }

  const shippedIds = new Set(shipped.map((entry) => entry.itemId));
  const rolledBack = [...rolledBackReasons.entries()]
    .filter(([itemId]) => !shippedIds.has(itemId))
    .map(([itemId, reason]) => ({ itemId, reason }));
  const blocked = [...blockedReasons.entries()].map(([itemId, reason]) => ({ itemId, reason }));

  const costIds = new Set<string>([...costByItem.keys(), ...unknownCostItems]);
  const costPerItem = [...costIds]
    .sort((a, b) => a.localeCompare(b))
    .map((itemId) => ({
      itemId,
      costUsd: roundUsd(costByItem.get(itemId) ?? 0),
      costKnown: !unknownCostItems.has(itemId)
    }));
  const costUnavailable = [...unknownCostItems].map((itemId) => ({
    itemId,
    reason: COST_UNAVAILABLE_REASON
  }));
  const requestCaps = [...requestCapByItem.entries()].map(([itemId, count]) => ({ itemId, count }));
  const timePerItem = [...timeByItem.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([itemId, ms]) => ({ itemId, seconds: Math.round(ms / 1000) }));

  const needsYou: string[] = [];
  for (const entry of shipped) {
    needsYou.push(
      entry.prUrl
        ? `Review and merge ${entry.itemId}: ${entry.prUrl}`
        : `Review and merge ${entry.itemId}: pull request created (no URL parsed)`
    );
    if (entry.sonarGate !== null && entry.sonarGate !== "OK") {
      needsYou.push(`SonarQube gate for ${entry.itemId} is ${entry.sonarGate}`);
    }
  }
  for (const entry of costUnavailable) {
    needsYou.push(`Cost unavailable for ${entry.itemId}: ${entry.reason}`);
  }
  for (const entry of requestCaps) {
    needsYou.push(`Item ${entry.itemId} stopped at the ${entry.count}-request limit`);
  }
  for (const entry of rolledBack) {
    needsYou.push(`Item ${entry.itemId} failed verification; branch left unpushed (${entry.reason})`);
  }
  for (const entry of blocked) {
    needsYou.push(`Item ${entry.itemId} is blocked: ${entry.reason}`);
  }
  const failingPatrol = patrolFindings.filter((finding) => finding.testOutcome !== "passed");
  if (failingPatrol.length > 0) {
    const latest = failingPatrol[failingPatrol.length - 1];
    if (latest) {
      needsYou.push(`Patrol found ${latest.testOutcome} tests on origin/main${latest.excerpt ? `: ${latest.excerpt}` : ""}`);
    }
  }
  const latestPatrol = patrolFindings[patrolFindings.length - 1];
  if (latestPatrol && typeof latestPatrol.sonarIssueCount === "number" && latestPatrol.sonarIssueCount > 0) {
    needsYou.push(`SonarQube reports ${latestPatrol.sonarIssueCount} open issue(s) on main`);
  }

  const testCount = shipped.reduce((sum, entry) => sum + entry.testCount, 0);

  return {
    night,
    firstProblem: firstProblem ?? "No problems were logged.",
    shipped,
    rolledBack,
    costPerItem,
    costUnavailable,
    requestCaps,
    totalCostUsd: roundUsd(totalCostUsd),
    timePerItem,
    patrolFindings,
    blocked,
    needsYou,
    testCount,
    eventsCount: events.length,
    heartbeatCount
  };
}

export const FALLBACK_SUMMARY =
  "Deterministic report generated from the saved night log; review the sections and pull requests below.";

/** Accepts an agent summary only when it contains no numerals, so no number comes from the model. */
export function acceptAgentSummary(content: string): string | null {
  const trimmed = content.trim().replace(/\s+/g, " ");
  if (trimmed === "") return null;
  if (/\d/.test(trimmed)) return null;
  return trimmed;
}

function formatCost(costUsd: number, costKnown: boolean): string {
  return costKnown ? `$${costUsd.toFixed(4)}` : "cost unavailable";
}

function renderCostRows(data: ReportData): string[] {
  return data.costPerItem.map(
    (entry) => `| ${entry.itemId} | ${formatCost(entry.costUsd, entry.costKnown)} |`
  );
}

export function renderReportMarkdown(data: ReportData, summary: string | null): string {
  const lines: string[] = [];
  lines.push(`# CivicLevy night report — ${data.night}`, "");
  lines.push(`> ${summary ?? FALLBACK_SUMMARY}`, "");
  lines.push("## What went wrong first", "", data.firstProblem);
  for (const entry of data.costUnavailable) {
    lines.push("", `- ${entry.itemId}: cost unavailable (${entry.reason})`);
  }
  for (const entry of data.requestCaps) {
    lines.push("", `- ${entry.itemId}: stopped at the ${entry.count}-request limit`);
  }
  lines.push("");
  lines.push("## Items shipped", "");
  if (data.shipped.length === 0) lines.push("None.");
  for (const entry of data.shipped) {
    const link = entry.prUrl ? `[${entry.prUrl}](${entry.prUrl})` : "pull request created";
    lines.push(
      `- ${entry.itemId}: ${link} — tests: ${entry.testCount} — cost: ${formatCost(entry.costUsd, entry.costKnown)} — time: ${entry.timeSeconds}s — SonarQube: ${entry.sonarGate ?? "unavailable"}`
    );
  }
  lines.push("", "## Items rolled back", "");
  if (data.rolledBack.length === 0) lines.push("None.");
  for (const entry of data.rolledBack) lines.push(`- ${entry.itemId}: ${entry.reason}`);
  lines.push("", "## Cost", "", "| Item | Cost (USD) |", "| --- | --- |", ...renderCostRows(data));
  lines.push("", `Total: $${data.totalCostUsd.toFixed(4)}`, "");
  lines.push("## Time", "", "| Item | Time (s) |", "| --- | --- |");
  for (const entry of data.timePerItem) lines.push(`| ${entry.itemId} | ${entry.seconds} |`);
  lines.push("", "## Patrol findings", "");
  if (data.patrolFindings.length === 0) lines.push("None.");
  for (const finding of data.patrolFindings) {
    lines.push(
      `- ${finding.ts}: tests ${finding.testOutcome}; sonar issues: ${finding.sonarIssueCount ?? "unavailable"}${finding.excerpt ? `; ${finding.excerpt}` : ""}`
    );
  }
  lines.push("", "## Needs you", "");
  if (data.needsYou.length === 0) lines.push("None.");
  for (const entry of data.needsYou) lines.push(`- ${entry}`);
  lines.push("", `Tests total: ${data.testCount} · events: ${data.eventsCount} · heartbeats: ${data.heartbeatCount}`, "");
  return lines.join("\n");
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderReportHtml(data: ReportData, summary: string | null): string {
  const parts: string[] = [];
  parts.push("<!doctype html>");
  parts.push('<html lang="en"><head><meta charset="utf-8">');
  parts.push(`<title>CivicLevy night report — ${escapeHtml(data.night)}</title>`);
  parts.push("<style>body{font-family:system-ui,sans-serif;max-width:52rem;margin:2rem auto;line-height:1.5}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.3rem .6rem}</style>");
  parts.push("</head><body>");
  parts.push(`<h1>CivicLevy night report — ${escapeHtml(data.night)}</h1>`);
  parts.push(`<p><em>${escapeHtml(summary ?? FALLBACK_SUMMARY)}</em></p>`);
  parts.push("<h2>What went wrong first</h2>");
  parts.push(`<p>${escapeHtml(data.firstProblem)}</p>`);
  if (data.costUnavailable.length > 0 || data.requestCaps.length > 0) {
    parts.push("<ul>");
    for (const entry of data.costUnavailable) {
      parts.push(
        `<li>${escapeHtml(entry.itemId)}: cost unavailable (${escapeHtml(entry.reason)})</li>`
      );
    }
    for (const entry of data.requestCaps) {
      parts.push(
        `<li>${escapeHtml(entry.itemId)}: stopped at the ${entry.count}-request limit</li>`
      );
    }
    parts.push("</ul>");
  }
  parts.push("<h2>Items shipped</h2>");
  if (data.shipped.length === 0) parts.push("<p>None.</p>");
  else {
    parts.push("<ul>");
    for (const entry of data.shipped) {
      const link = entry.prUrl
        ? `<a href="${escapeHtml(entry.prUrl)}">${escapeHtml(entry.prUrl)}</a>`
        : "pull request created";
      parts.push(
        `<li>${escapeHtml(entry.itemId)}: ${link} — tests: ${entry.testCount} — cost: ${formatCost(entry.costUsd, entry.costKnown)} — time: ${entry.timeSeconds}s — SonarQube: ${escapeHtml(entry.sonarGate ?? "unavailable")}</li>`
      );
    }
    parts.push("</ul>");
  }
  parts.push("<h2>Items rolled back</h2>");
  if (data.rolledBack.length === 0) parts.push("<p>None.</p>");
  else {
    parts.push("<ul>");
    for (const entry of data.rolledBack) {
      parts.push(`<li>${escapeHtml(entry.itemId)}: ${escapeHtml(entry.reason)}</li>`);
    }
    parts.push("</ul>");
  }
  parts.push("<h2>Cost</h2>");
  parts.push("<table><thead><tr><th>Item</th><th>Cost (USD)</th></tr></thead><tbody>");
  for (const entry of data.costPerItem) {
    parts.push(
      `<tr><td>${escapeHtml(entry.itemId)}</td><td>${formatCost(entry.costUsd, entry.costKnown)}</td></tr>`
    );
  }
  parts.push("</tbody></table>");
  parts.push(`<p>Total: $${data.totalCostUsd.toFixed(4)}</p>`);
  parts.push("<h2>Time</h2>");
  parts.push("<table><thead><tr><th>Item</th><th>Time (s)</th></tr></thead><tbody>");
  for (const entry of data.timePerItem) {
    parts.push(`<tr><td>${escapeHtml(entry.itemId)}</td><td>${entry.seconds}</td></tr>`);
  }
  parts.push("</tbody></table>");
  parts.push("<h2>Patrol findings</h2>");
  if (data.patrolFindings.length === 0) parts.push("<p>None.</p>");
  else {
    parts.push("<ul>");
    for (const finding of data.patrolFindings) {
      parts.push(
        `<li>${escapeHtml(finding.ts)}: tests ${escapeHtml(finding.testOutcome)}; sonar issues: ${finding.sonarIssueCount ?? "unavailable"}${finding.excerpt ? `; ${escapeHtml(finding.excerpt)}` : ""}</li>`
      );
    }
    parts.push("</ul>");
  }
  parts.push("<h2>Needs you</h2>");
  if (data.needsYou.length === 0) parts.push("<p>None.</p>");
  else {
    parts.push("<ul>");
    for (const entry of data.needsYou) parts.push(`<li>${escapeHtml(entry)}</li>`);
    parts.push("</ul>");
  }
  parts.push(
    `<p>Tests total: ${data.testCount} · events: ${data.eventsCount} · heartbeats: ${data.heartbeatCount}</p>`
  );
  parts.push("</body></html>", "");
  return parts.join("\n");
}

export type ReportAgentRunner = (input: {
  name: string;
  instructions: string;
  input: string;
  provider: ReturnType<typeof createDeepSeekProvider>;
  maxRunUsd: number;
}) => Promise<{ content: string; costUsd: number }>;

export interface ReportSummaryDependencies {
  events: readonly NightEvent[];
  night: string;
  config: CrewConfig;
  env: Record<string, string | undefined>;
  providerFactory?: AgentProviderFactory;
  agentRunner?: ReportAgentRunner;
}

export interface ReportSummaryResult {
  summary: string | null;
  source: "agent" | "template";
  costUsd: number;
  note?: string;
}

const REPORT_INSTRUCTIONS = `You write a one or two sentence plain-language opening note for an overnight engineering report.
Summarize what happened in neutral terms from the facts provided. Do not include any numerals, currency amounts, counts, times or identifiers containing digits. Return only the note.`;

export async function runReportSummary(deps: ReportSummaryDependencies): Promise<ReportSummaryResult> {
  const apiKey = deps.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    return { summary: null, source: "template", costUsd: 0, note: "DEEPSEEK_API_KEY is not set" };
  }
  try {
    const factory = deps.providerFactory ?? createDeepSeekProvider;
    const provider = factory({
      modelId: `deepseek:${deps.config.models.report}`,
      llmModel: deps.config.models.report,
      baseUrl: deps.config.models.baseUrl,
      apiKey
    });
    const data = buildReportData(deps.events, deps.night);
    const facts = JSON.stringify({
      night: deps.night,
      firstProblem: data.firstProblem,
      shipped: data.shipped.map((entry) => entry.itemId),
      rolledBack: data.rolledBack.map((entry) => entry.itemId),
      blocked: data.blocked.map((entry) => entry.itemId),
      patrol: data.patrolFindings.map((entry) => entry.testOutcome)
    });
    const runner = deps.agentRunner ?? runOmegaAgentTask;
    const result = await runner({
      name: "CivicLevy report writer",
      instructions: REPORT_INSTRUCTIONS,
      input: facts,
      provider,
      maxRunUsd: deps.config.budgets.reportRunUsd
    });
    const accepted = acceptAgentSummary(result.content);
    if (accepted === null) {
      return { summary: null, source: "template", costUsd: result.costUsd, note: "report agent summary rejected" };
    }
    return { summary: accepted, source: "agent", costUsd: result.costUsd };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { summary: null, source: "template", costUsd: 0, note: `report agent unavailable: ${message}` };
  }
}

export interface WriteReportOptions {
  reportDir: string;
  night: string;
  events: readonly NightEvent[];
  summary: string | null;
  writeFileImpl?: (path: string, content: string) => Promise<void>;
}

export interface WrittenReport {
  data: ReportData;
  markdown: string;
  html: string;
  mdPath: string;
  htmlPath: string;
}

export async function writeReportFiles(options: WriteReportOptions): Promise<WrittenReport> {
  const write = options.writeFileImpl ?? ((path: string, content: string) => writeFile(path, content, "utf8"));
  const data = buildReportData(options.events, options.night);
  const markdown = renderReportMarkdown(data, options.summary);
  const html = renderReportHtml(data, options.summary);
  await mkdir(options.reportDir, { recursive: true });
  const mdPath = join(options.reportDir, "report.md");
  const htmlPath = join(options.reportDir, "report.html");
  await write(mdPath, markdown);
  await write(htmlPath, html);
  return { data, markdown, html, mdPath, htmlPath };
}
