import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { catIsoFromTimestamp } from "./clock.js";
import { isItemFailureEvent } from "./ledger.js";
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

export interface ReportFixRound {
  itemId: string;
  round: number;
  trigger: string;
  result: string;
  pushed: boolean;
  costUsd: number | null;
  failedChecks: string;
}

export interface ReportFinalGate {
  itemId: string;
  sonarGate: string | null;
  ciStatus: string | null;
  rounds: number;
  timedOut: boolean;
  failedChecks: string;
}

export interface ReportData {
  night: string;
  firstProblem: string;
  shipped: ReportShipped[];
  catchUps: string[];
  fixRounds: ReportFixRound[];
  finalGates: ReportFinalGate[];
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

const BAD_OUTCOMES = new Set(["failed", "deferred", "error", "timed_out", "blocked", "request_cap"]);

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function stringField(event: NightEvent, key: string): string | null {
  const value = event[key];
  if (typeof value === "string") return value;
  return null;
}

function numberFieldOr(event: NightEvent, key: string, fallback: number): number {
  const value = event[key];
  if (typeof value === "number") return value;
  return fallback;
}

function optionalNumberField(event: NightEvent, key: string): number | null {
  const value = event[key];
  if (typeof value === "number") return value;
  return null;
}

function describeProblem(event: NightEvent): string {
  const item = typeof event.item === "string" ? ` ${event.item}` : "";
  const reasonText = stringField(event, "reason");
  const reason = reasonText !== null && reasonText !== "" ? `: ${reasonText}` : "";
  return `${event.step}${item} ${event.outcome}${reason}`;
}

function itemIdOf(event: NightEvent): string | null {
  if (typeof event.item === "string") return event.item;
  return null;
}

function isUnknownCostEvent(event: NightEvent): event is NightEvent & { item: string } {
  return typeof event.item === "string" && event.costKnown === false;
}

function isHeartbeatEvent(event: NightEvent): boolean {
  return event.step === "heartbeat" || (event.step === "patrol" && event.outcome === "heartbeat");
}

function isShippedEvent(event: NightEvent): event is NightEvent & { item: string } {
  return event.step === "ship" && event.outcome === "shipped" && typeof event.item === "string";
}

function isFailedAttemptEvent(event: NightEvent): event is NightEvent & { item: string } {
  return typeof event.item === "string" && isItemFailureEvent(event);
}

function isBlockedEvent(event: NightEvent): event is NightEvent & { item: string } {
  return event.outcome === "blocked" && typeof event.item === "string";
}

function isRequestCapEvent(event: NightEvent): event is NightEvent & { item: string } {
  return event.outcome === "request_cap" && typeof event.item === "string";
}

function addMapValue(map: Map<string, number>, key: string, value: number): void {
  map.set(key, (map.get(key) ?? 0) + value);
}

interface EventStats {
  costByItem: Map<string, number>;
  unknownCostItems: Set<string>;
  timeByItem: Map<string, number>;
  totalCostUsd: number;
  heartbeatCount: number;
}

function accumulateEventStats(stats: EventStats, event: NightEvent): void {
  if (isHeartbeatEvent(event)) stats.heartbeatCount += 1;
  if (isUnknownCostEvent(event)) stats.unknownCostItems.add(event.item);
  const item = itemIdOf(event);
  const cost = optionalNumberField(event, "costUsd");
  if (cost !== null) {
    stats.totalCostUsd += cost;
    if (item !== null) addMapValue(stats.costByItem, item, cost);
  }
  const duration = optionalNumberField(event, "durationMs");
  if (duration !== null && item !== null) addMapValue(stats.timeByItem, item, duration);
}

function collectEventStats(events: readonly NightEvent[]): EventStats {
  const stats: EventStats = {
    costByItem: new Map<string, number>(),
    unknownCostItems: new Set<string>(),
    timeByItem: new Map<string, number>(),
    totalCostUsd: 0,
    heartbeatCount: 0
  };
  for (const event of events) accumulateEventStats(stats, event);
  return stats;
}

function collectSonarGates(events: readonly NightEvent[]): Map<string, string> {
  const gates = new Map<string, string>();
  for (const event of events) {
    const item = itemIdOf(event);
    const gate = stringField(event, "sonarGate");
    if (item !== null && gate !== null) gates.set(item, gate);
  }
  return gates;
}

function collectShipped(
  events: readonly NightEvent[],
  stats: EventStats,
  sonarGates: ReadonlyMap<string, string>
): ReportShipped[] {
  const shipped: ReportShipped[] = [];
  for (const event of events) {
    if (!isShippedEvent(event)) continue;
    const item = event.item;
    shipped.push({
      itemId: item,
      prUrl: stringField(event, "prUrl"),
      prNumber: optionalNumberField(event, "prNumber"),
      testCount: numberFieldOr(event, "testCount", 0),
      costUsd: roundUsd(stats.costByItem.get(item) ?? 0),
      costKnown: !stats.unknownCostItems.has(item),
      timeSeconds: Math.round((stats.timeByItem.get(item) ?? 0) / 1000),
      sonarGate: sonarGates.get(item) ?? null
    });
  }
  return shipped;
}

interface GateReasons {
  rolledBackReasons: Map<string, string>;
  blockedReasons: Map<string, string>;
}

function collectGateReasons(events: readonly NightEvent[]): GateReasons {
  const rolledBackReasons = new Map<string, string>();
  const blockedReasons = new Map<string, string>();
  for (const event of events) {
    if (isFailedAttemptEvent(event)) {
      rolledBackReasons.set(event.item, stringField(event, "reason") ?? event.outcome);
    }
    if (isBlockedEvent(event)) {
      blockedReasons.set(event.item, stringField(event, "reason") ?? "blocked");
    }
  }
  return { rolledBackReasons, blockedReasons };
}

function describeFailedChecks(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const name = typeof entry.name === "string" && entry.name !== "" ? entry.name : "check";
    const state =
      typeof entry.state === "string" && entry.state !== ""
        ? entry.state
        : typeof entry.bucket === "string" && entry.bucket !== ""
          ? entry.bucket
          : "failed";
    const description = typeof entry.description === "string" && entry.description !== "" ? ` (${entry.description})` : "";
    parts.push(`${name}: ${state}${description}`);
  }
  return parts.join(", ");
}

function collectFixRounds(events: readonly NightEvent[]): ReportFixRound[] {
  const rounds: ReportFixRound[] = [];
  for (const event of events) {
    if (event.step !== "ship" || event.outcome !== "fix_round" || typeof event.item !== "string") continue;
    rounds.push({
      itemId: event.item,
      round: numberFieldOr(event, "round", 0),
      trigger: stringField(event, "trigger") ?? "unknown",
      result: stringField(event, "result") ?? "unknown",
      pushed: event.pushed === true,
      costUsd: optionalNumberField(event, "costUsd"),
      failedChecks: describeFailedChecks(event.failedChecks)
    });
  }
  return rounds;
}

function collectFinalGates(events: readonly NightEvent[]): ReportFinalGate[] {
  const gates: ReportFinalGate[] = [];
  for (const event of events) {
    if (event.step !== "ship" || event.outcome !== "final_gate" || typeof event.item !== "string") continue;
    gates.push({
      itemId: event.item,
      sonarGate: stringField(event, "sonarGate"),
      ciStatus: stringField(event, "ciStatus"),
      rounds: numberFieldOr(event, "rounds", 0),
      timedOut: event.timedOut === true,
      failedChecks: describeFailedChecks(event.failedChecks)
    });
  }
  return gates;
}

function postShipNeedsYou(gates: readonly ReportFinalGate[]): string[] {
  const needs: string[] = [];
  for (const gate of gates) {
    if (gate.ciStatus === "red") {
      const suffix = gate.failedChecks !== "" ? `: ${gate.failedChecks}` : "";
      needs.push(`CI checks for ${gate.itemId} are still red after ${gate.rounds} fix round(s)${suffix}`);
    } else if (gate.timedOut && (gate.ciStatus === "pending" || gate.sonarGate === null)) {
      needs.push(`Post-ship checks for ${gate.itemId} timed out while pending`);
    }
  }
  return needs;
}

function collectPatrolFindings(events: readonly NightEvent[]): ReportPatrolFinding[] {
  const findings: ReportPatrolFinding[] = [];
  for (const event of events) {
    if (event.step !== "patrol" || event.outcome !== "heartbeat") continue;
    findings.push({
      ts: catIsoFromTimestamp(event.ts),
      testOutcome: stringField(event, "testOutcome") ?? "unknown",
      excerpt: stringField(event, "testExcerpt") ?? "",
      sonarIssueCount: optionalNumberField(event, "sonarIssues")
    });
  }
  return findings;
}

function requestCapCount(event: NightEvent): number {
  if (typeof event.maxModelRequests === "number") return event.maxModelRequests;
  if (typeof event.count === "number") return event.count;
  return 0;
}

function collectRequestCaps(events: readonly NightEvent[]): { itemId: string; count: number }[] {
  const requestCapByItem = new Map<string, number>();
  for (const event of events) {
    if (!isRequestCapEvent(event)) continue;
    if (!requestCapByItem.has(event.item)) requestCapByItem.set(event.item, requestCapCount(event));
  }
  return [...requestCapByItem.entries()].map(([itemId, count]) => ({ itemId, count }));
}

function findFirstProblem(events: readonly NightEvent[]): string | null {
  for (const event of events) {
    if (BAD_OUTCOMES.has(event.outcome)) return describeProblem(event);
  }
  return null;
}

function buildCostPerItem(stats: EventStats): { itemId: string; costUsd: number; costKnown: boolean }[] {
  const costIds = new Set<string>([...stats.costByItem.keys(), ...stats.unknownCostItems]);
  return [...costIds].sort((a, b) => a.localeCompare(b)).map((itemId) => ({
    itemId,
    costUsd: roundUsd(stats.costByItem.get(itemId) ?? 0),
    costKnown: !stats.unknownCostItems.has(itemId)
  }));
}

function buildTimePerItem(stats: EventStats): { itemId: string; seconds: number }[] {
  return [...stats.timeByItem.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([itemId, ms]) => ({ itemId, seconds: Math.round(ms / 1000) }));
}

function shippedNeedsYou(shipped: readonly ReportShipped[]): string[] {
  const needs: string[] = [];
  for (const entry of shipped) {
    const target = entry.prUrl
      ? `${entry.itemId}: ${entry.prUrl}`
      : `${entry.itemId}: pull request created (no URL parsed)`;
    needs.push(`Review and merge ${target}`);
    if (entry.sonarGate !== null && entry.sonarGate !== "OK") {
      needs.push(`SonarQube gate for ${entry.itemId} is ${entry.sonarGate}`);
    }
  }
  return needs;
}

function patrolNeedsYou(findings: readonly ReportPatrolFinding[]): string[] {
  const needs: string[] = [];
  const failingPatrol = findings.filter((finding) => finding.testOutcome !== "passed");
  const latestFailing = failingPatrol.at(-1);
  if (latestFailing) {
    let suffix = "";
    if (latestFailing.excerpt !== "") suffix = `: ${latestFailing.excerpt}`;
    needs.push(`Patrol found ${latestFailing.testOutcome} tests on origin/main${suffix}`);
  }
  const latestPatrol = findings.at(-1);
  if (
    latestPatrol &&
    typeof latestPatrol.sonarIssueCount === "number" &&
    latestPatrol.sonarIssueCount > 0
  ) {
    needs.push(`SonarQube reports ${latestPatrol.sonarIssueCount} open issue(s) on main`);
  }
  return needs;
}

/** Every number in the report comes from the saved night log events. */
export function buildReportData(events: readonly NightEvent[], night: string): ReportData {
  const stats = collectEventStats(events);
  const sonarGates = collectSonarGates(events);
  const shipped = collectShipped(events, stats, sonarGates);
  const fixRounds = collectFixRounds(events);
  const finalGates = collectFinalGates(events);
  const reasons = collectGateReasons(events);
  const shippedIds = new Set(shipped.map((entry) => entry.itemId));
  const rolledBack = [...reasons.rolledBackReasons.entries()]
    .filter(([itemId]) => !shippedIds.has(itemId))
    .map(([itemId, reason]) => ({ itemId, reason }));
  const blocked = [...reasons.blockedReasons.entries()].map(([itemId, reason]) => ({ itemId, reason }));
  const costPerItem = buildCostPerItem(stats);
  const costUnavailable = [...stats.unknownCostItems].map((itemId) => ({
    itemId,
    reason: COST_UNAVAILABLE_REASON
  }));
  const requestCaps = collectRequestCaps(events);
  const timePerItem = buildTimePerItem(stats);
  const patrolFindings = collectPatrolFindings(events);
  const catchUps = events.filter((event) => event.step === "catch-up" || event.step === "catch-up-fix");
  const merged = new Set(events.filter((event) => event.step === "siblings").flatMap((event) => event.merged));
  const needsYou = [
    ...events.filter((event) => event.step === "ship" && event.outcome === "deferred").map(describeProblem),
    ...catchUps.filter((event) => event.outcome === "failed").map(describeProblem),
    ...shippedNeedsYou(shipped.filter((entry) => !merged.has(entry.prNumber))),
    ...postShipNeedsYou(finalGates),
    ...costUnavailable.map((entry) => `Cost unavailable for ${entry.itemId}: ${entry.reason}`),
    ...requestCaps.map((entry) => `Item ${entry.itemId} stopped at the ${entry.count}-request limit`),
    ...rolledBack.map((entry) => `Item ${entry.itemId} failed verification; branch left unpushed (${entry.reason})`),
    ...blocked.map((entry) => `Item ${entry.itemId} is blocked: ${entry.reason}`),
    ...patrolNeedsYou(patrolFindings)
  ];
  const testCount = shipped.reduce((sum, entry) => sum + entry.testCount, 0);
  return {
    night,
    firstProblem: findFirstProblem(events) ?? "No problems were logged.",
    shipped,
    catchUps: catchUps.map((event) => {
      const trigger = stringField(event, "trigger");
      return describeProblem(event) + (trigger ? ` (${trigger})` : "");
    }),
    fixRounds,
    finalGates,
    rolledBack,
    costPerItem,
    costUnavailable,
    requestCaps,
    totalCostUsd: roundUsd(stats.totalCostUsd),
    timePerItem,
    patrolFindings,
    blocked,
    needsYou,
    testCount,
    eventsCount: events.length,
    heartbeatCount: stats.heartbeatCount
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
  if (costKnown) return `$${costUsd.toFixed(4)}`;
  return "cost unavailable";
}

function renderCostRows(data: ReportData): string[] {
  return data.costPerItem.map(
    (entry) => `| ${entry.itemId} | ${formatCost(entry.costUsd, entry.costKnown)} |`
  );
}

function markdownHeader(data: ReportData, summary: string | null): string[] {
  return [`# CivicLevy night report — ${data.night}`, "", `> ${summary ?? FALLBACK_SUMMARY}`, ""];
}

function markdownWhatWentWrong(data: ReportData): string[] {
  const lines = ["## What went wrong first", "", data.firstProblem];
  for (const entry of data.costUnavailable) {
    lines.push("", `- ${entry.itemId}: cost unavailable (${entry.reason})`);
  }
  for (const entry of data.requestCaps) {
    lines.push("", `- ${entry.itemId}: stopped at the ${entry.count}-request limit`);
  }
  lines.push("");
  return lines;
}

function markdownShipped(data: ReportData): string[] {
  const lines = ["## Items shipped", ""];
  if (data.shipped.length === 0) {
    lines.push("None.", "");
    return lines;
  }
  for (const entry of data.shipped) {
    const link = entry.prUrl ? `[${entry.prUrl}](${entry.prUrl})` : "pull request created";
    const sonarGate = entry.sonarGate ?? "unavailable";
    lines.push(
      `- ${entry.itemId}: ${link} — tests: ${entry.testCount} — cost: ${formatCost(entry.costUsd, entry.costKnown)} — time: ${entry.timeSeconds}s — SonarQube: ${sonarGate}`
    );
  }
  lines.push("");
  return lines;
}

function markdownPostShip(data: ReportData): string[] {
  if (!data.catchUps.length && data.fixRounds.length === 0 && data.finalGates.length === 0) return [];
  const lines = ["## Post-ship checks", "", ...data.catchUps.map((line) => `- ${line}`)];
  for (const round of data.fixRounds) {
    const cost = round.costUsd === null ? "" : ` — cost: $${round.costUsd.toFixed(4)}`;
    const checks = round.failedChecks !== "" ? ` — failing checks: ${round.failedChecks}` : "";
    lines.push(`- ${round.itemId} fix round ${round.round}: ${round.trigger} -> ${round.result}${cost}${checks}`);
  }
  for (const gate of data.finalGates) {
    const timeout = gate.timedOut ? " (timed out)" : "";
    const checks = gate.failedChecks !== "" ? ` — failing checks: ${gate.failedChecks}` : "";
    lines.push(
      `- ${gate.itemId} final gate: CI ${gate.ciStatus ?? "unavailable"}; SonarQube ${gate.sonarGate ?? "unavailable"}; fix rounds ${gate.rounds}${timeout}${checks}`
    );
  }
  lines.push("");
  return lines;
}

function markdownRolledBack(data: ReportData): string[] {
  const lines = ["## Items rolled back", ""];
  if (data.rolledBack.length === 0) {
    lines.push("None.", "");
    return lines;
  }
  for (const entry of data.rolledBack) lines.push(`- ${entry.itemId}: ${entry.reason}`);
  lines.push("");
  return lines;
}

function markdownCost(data: ReportData): string[] {
  return [
    "## Cost",
    "",
    "| Item | Cost (USD) |",
    "| --- | --- |",
    ...renderCostRows(data),
    "",
    `Total: $${data.totalCostUsd.toFixed(4)}`,
    ""
  ];
}

function markdownTime(data: ReportData): string[] {
  const lines = ["## Time", "", "| Item | Time (s) |", "| --- | --- |"];
  for (const entry of data.timePerItem) lines.push(`| ${entry.itemId} | ${entry.seconds} |`);
  lines.push("");
  return lines;
}

function markdownPatrol(data: ReportData): string[] {
  const lines = ["## Patrol findings", ""];
  if (data.patrolFindings.length === 0) {
    lines.push("None.", "");
    return lines;
  }
  for (const finding of data.patrolFindings) {
    const sonarIssues = finding.sonarIssueCount ?? "unavailable";
    let excerptSuffix = "";
    if (finding.excerpt !== "") excerptSuffix = `; ${finding.excerpt}`;
    lines.push(
      `- ${finding.ts}: tests ${finding.testOutcome}; sonar issues: ${sonarIssues}${excerptSuffix}`
    );
  }
  lines.push("");
  return lines;
}

function markdownNeedsYou(data: ReportData): string[] {
  const lines = ["## Needs you", ""];
  if (data.needsYou.length === 0) {
    lines.push("None.", "");
    return lines;
  }
  for (const entry of data.needsYou) lines.push(`- ${entry}`);
  lines.push("");
  return lines;
}

export function renderReportMarkdown(data: ReportData, summary: string | null): string {
  return [
    ...markdownHeader(data, summary),
    ...markdownWhatWentWrong(data),
    ...markdownShipped(data),
    ...markdownPostShip(data),
    ...markdownRolledBack(data),
    ...markdownCost(data),
    ...markdownTime(data),
    ...markdownPatrol(data),
    ...markdownNeedsYou(data),
    `Tests total: ${data.testCount} · events: ${data.eventsCount} · heartbeats: ${data.heartbeatCount}`,
    ""
  ].join("\n");
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function htmlHead(data: ReportData, summary: string | null): string[] {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<title>CivicLevy night report — ${escapeHtml(data.night)}</title>`,
    "<style>body{font-family:system-ui,sans-serif;max-width:52rem;margin:2rem auto;line-height:1.5}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.3rem .6rem}</style>",
    "</head><body>",
    `<h1>CivicLevy night report — ${escapeHtml(data.night)}</h1>`,
    `<p><em>${escapeHtml(summary ?? FALLBACK_SUMMARY)}</em></p>`
  ];
}

function htmlWhatWentWrong(data: ReportData): string[] {
  const parts = ["<h2>What went wrong first</h2>", `<p>${escapeHtml(data.firstProblem)}</p>`];
  if (data.costUnavailable.length > 0 || data.requestCaps.length > 0) {
    const unavailableItems = data.costUnavailable.map(
      (entry) => `<li>${escapeHtml(entry.itemId)}: cost unavailable (${escapeHtml(entry.reason)})</li>`
    );
    const capItems = data.requestCaps.map(
      (entry) => `<li>${escapeHtml(entry.itemId)}: stopped at the ${entry.count}-request limit</li>`
    );
    parts.push("<ul>", ...unavailableItems, ...capItems, "</ul>");
  }
  return parts;
}

function htmlPrLink(prUrl: string | null): string {
  if (prUrl === null) return "pull request created";
  const escaped = escapeHtml(prUrl);
  return `<a href="${escaped}">${escaped}</a>`;
}

function htmlShipped(data: ReportData): string[] {
  const parts = ["<h2>Items shipped</h2>"];
  if (data.shipped.length === 0) {
    parts.push("<p>None.</p>");
    return parts;
  }
  const items = data.shipped.map((entry) => {
    const sonarGate = escapeHtml(entry.sonarGate ?? "unavailable");
    return `<li>${escapeHtml(entry.itemId)}: ${htmlPrLink(entry.prUrl)} — tests: ${entry.testCount} — cost: ${formatCost(entry.costUsd, entry.costKnown)} — time: ${entry.timeSeconds}s — SonarQube: ${sonarGate}</li>`;
  });
  parts.push("<ul>", ...items, "</ul>");
  return parts;
}

function htmlPostShip(data: ReportData): string[] {
  if (!data.catchUps.length && data.fixRounds.length === 0 && data.finalGates.length === 0) return [];
  const items = data.catchUps.map((line) => `<li>${escapeHtml(line)}</li>`);
  for (const round of data.fixRounds) {
    const cost = round.costUsd === null ? "" : ` — cost: $${round.costUsd.toFixed(4)}`;
    const checks = round.failedChecks !== "" ? ` — failing checks: ${round.failedChecks}` : "";
    items.push(
      `<li>${escapeHtml(round.itemId)} fix round ${round.round}: ${escapeHtml(round.trigger)} &rarr; ${escapeHtml(round.result)}${escapeHtml(cost)}${escapeHtml(checks)}</li>`
    );
  }
  for (const gate of data.finalGates) {
    const timeout = gate.timedOut ? " (timed out)" : "";
    const checks = gate.failedChecks !== "" ? ` — failing checks: ${gate.failedChecks}` : "";
    items.push(
      `<li>${escapeHtml(gate.itemId)} final gate: CI ${escapeHtml(gate.ciStatus ?? "unavailable")}; SonarQube ${escapeHtml(gate.sonarGate ?? "unavailable")}; fix rounds ${gate.rounds}${escapeHtml(timeout)}${escapeHtml(checks)}</li>`
    );
  }
  return ["<h2>Post-ship checks</h2>", "<ul>", ...items, "</ul>"];
}

function htmlRolledBack(data: ReportData): string[] {
  const parts = ["<h2>Items rolled back</h2>"];
  if (data.rolledBack.length === 0) {
    parts.push("<p>None.</p>");
    return parts;
  }
  const items = data.rolledBack.map(
    (entry) => `<li>${escapeHtml(entry.itemId)}: ${escapeHtml(entry.reason)}</li>`
  );
  parts.push("<ul>", ...items, "</ul>");
  return parts;
}

function htmlCost(data: ReportData): string[] {
  return [
    "<h2>Cost</h2>",
    "<table><thead><tr><th>Item</th><th>Cost (USD)</th></tr></thead><tbody>",
    ...data.costPerItem.map(
      (entry) =>
        `<tr><td>${escapeHtml(entry.itemId)}</td><td>${formatCost(entry.costUsd, entry.costKnown)}</td></tr>`
    ),
    "</tbody></table>",
    `<p>Total: $${data.totalCostUsd.toFixed(4)}</p>`
  ];
}

function htmlTime(data: ReportData): string[] {
  return [
    "<h2>Time</h2>",
    "<table><thead><tr><th>Item</th><th>Time (s)</th></tr></thead><tbody>",
    ...data.timePerItem.map(
      (entry) => `<tr><td>${escapeHtml(entry.itemId)}</td><td>${entry.seconds}</td></tr>`
    ),
    "</tbody></table>"
  ];
}

function patrolFindingHtml(finding: ReportPatrolFinding): string {
  const sonarIssues = finding.sonarIssueCount ?? "unavailable";
  let excerptSuffix = "";
  if (finding.excerpt !== "") excerptSuffix = `; ${escapeHtml(finding.excerpt)}`;
  return `<li>${escapeHtml(finding.ts)}: tests ${escapeHtml(finding.testOutcome)}; sonar issues: ${sonarIssues}${excerptSuffix}</li>`;
}

function htmlPatrol(data: ReportData): string[] {
  const parts = ["<h2>Patrol findings</h2>"];
  if (data.patrolFindings.length === 0) {
    parts.push("<p>None.</p>");
    return parts;
  }
  parts.push("<ul>", ...data.patrolFindings.map(patrolFindingHtml), "</ul>");
  return parts;
}

function htmlNeedsYou(data: ReportData): string[] {
  const parts = ["<h2>Needs you</h2>"];
  if (data.needsYou.length === 0) {
    parts.push("<p>None.</p>");
    return parts;
  }
  parts.push("<ul>", ...data.needsYou.map((entry) => `<li>${escapeHtml(entry)}</li>`), "</ul>");
  return parts;
}

export function renderReportHtml(data: ReportData, summary: string | null): string {
  return [
    ...htmlHead(data, summary),
    ...htmlWhatWentWrong(data),
    ...htmlShipped(data),
    ...htmlPostShip(data),
    ...htmlRolledBack(data),
    ...htmlCost(data),
    ...htmlTime(data),
    ...htmlPatrol(data),
    ...htmlNeedsYou(data),
    `<p>Tests total: ${data.testCount} · events: ${data.eventsCount} · heartbeats: ${data.heartbeatCount}</p>`,
    "</body></html>",
    ""
  ].join("\n");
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
