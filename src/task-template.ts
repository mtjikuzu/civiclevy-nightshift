import type { BacklogItem, CheckResult } from "./types.js";

export interface TemplateOptions {
  worktreePath: string;
  branch: string;
  productRepo: string;
}

const DEFAULT_OUT_OF_SCOPE = "everything not named in the item's description and Given/When/Then cases";

function stripScopeLead(rest: string): string {
  const trimmed = rest.trimStart();
  const lower = trimmed.toLowerCase();
  let remaining = trimmed;
  if (lower.startsWith("are ")) remaining = trimmed.slice(4);
  else if (lower.startsWith("is ")) remaining = trimmed.slice(3);
  return remaining.trimStart();
}

function outOfScope(description: string): string {
  const lower = description.toLowerCase();
  const marker = lower.indexOf("outside scope");
  if (marker === -1) return DEFAULT_OUT_OF_SCOPE;
  const rest = description.slice(marker + "outside scope".length);
  const text = stripScopeLead(rest);
  const dot = text.indexOf(".");
  const value = dot === -1 ? text : text.slice(0, dot);
  const trimmed = value.trim();
  if (trimmed === "") return DEFAULT_OUT_OF_SCOPE;
  return trimmed;
}

function allowsGoModChanges(item: BacklogItem): boolean {
  const text = `${item.description}\n${item.cases.join("\n")}`;
  // Roadmap decisions allow one new dependency (CEL), added once in E0.
  return item.id === "E0" || /\bgo\.mod\b|only new dependency|sole new dependency/i.test(text);
}

/** Deterministic Tirion task prompt in the style of the hand-run registration prompt. */
export function deterministicTaskPrompt(item: BacklogItem, options: TemplateOptions): string {
  const isBuildPack = item.source === "build-pack";
  const specRead = isBuildPack
    ? `Read ARCHITECTURE.md first and follow it. Then read specs/registry-build-pack.md sections 1 to 4 (including the domain model, state tables and rules) and, in section 5, item ${item.id}. Do NOT read anything after section 7's heading; the file's tail is out of scope.`
    : `Read ARCHITECTURE.md first and follow it. Then read specs/roadmap-v1.2.md "Precedence" and "Extended backlog" item ${item.id}, plus the product sections it references.`;

  const cases =
    item.cases.length > 0
      ? item.cases.map((entry, index) => `${index + 1}. ${entry}`).join("\n")
      : "No explicit Given/When/Then bullets are listed; derive cases from the item description.";

  const goModRule = allowsGoModChanges(item)
    ? "go.mod/go.sum may change only as the item allows; record why. Never add another go.mod, go.work or go.work.sum anywhere."
    : "go.mod/go.sum unchanged (no new dependencies). Never add another go.mod, go.work or go.work.sum anywhere.";

  return `You are working in ${options.worktreePath}, a git worktree of ${options.productRepo} on branch ${options.branch}, freshly cut from origin/main. Work only in your current directory; never create git worktrees or branches and never write outside it. Do not commit, push, or change branches.

${specRead}

## Task: build backlog ${item.id} (${item.title})

${item.description}

Out of scope: ${outOfScope(item.description)}.

Build on what exists in the repository: follow ARCHITECTURE.md, reuse the existing packages and their transaction variants instead of duplicating logic. Configured values come from the country pack, never hard-coded. Migrations are append-only: add new migrations after the latest one and never edit an applied migration.

## Tests

Every Given/When/Then case in ${item.id} becomes a test, exercised through the HTTP API where the case is user-facing. Check every persistent write through an independent fresh read. Use the controllable clock. Every test uses t.Parallel() and t.Context(). No mocks of the database. No skipped tests.

Cases:
${cases}

## Done means

All pass from ${options.worktreePath}:
- gofmt -l . prints nothing
- go vet ./...
- golangci-lint run reports 0 issues
- CGO_ENABLED=1 CIVICLEVY_REQUIRE_DB=1 CIVICLEVY_TEST_DATABASE_URL="postgres:///postgres?host=/var/run/postgresql" go test -count=1 -race -coverprofile=coverage.out ./... passes
- go tool cover shows every package at 85% or more, and new packages at 90% or more
- go tool cover -func=coverage.out shows every function you added or changed at 90% or more, including its error, disabled and not-found paths (SonarCloud gates new code at 80% by line and reads lower than package totals)
- every function you added or changed stays at cognitive complexity 15 or less (SonarCloud rule go:S3776 counts nesting, not just branches); split long handlers and services into small helpers from the start
- ${goModRule}
- no applied migration under internal/store/migrations/ is edited
- no new nolint or t.Skip

No nolint, no new dependencies unless allowed. Do not download tools or compilers; if something is missing, stop and say so.

## Shell rules

When you call the shell tool, never pass a \`shell\` argument at all; leave it out entirely (values like "bash" are rejected and waste the run). Single unchained commands; no $(...), no pipes into interpreters, no eval, no go run, no python, no curl or wget. Never read anything under /home/night/.config, /home/night/.ssh, or credentials files.

When everything is green, finish with a short summary: files added or changed, how each ${item.id} case is covered, and per-package coverage. Then stop and wait; do not start further work.
`;
}

export function buildRetryPrompt(item: BacklogItem, checks: readonly CheckResult[]): string {
  const failed = checks.filter((check) => !check.passed);
  const lines = failed
    .map((check) => `- ${check.name}: ${check.excerpt.replace(/\s+/g, " ").trim() || "failed"}`)
    .join("\n");
  return `Verification of ${item.id} (${item.title}) failed. Fix these failures in the existing worktree, then stop:

${lines || "- verification failed with no excerpt"}

Re-run the same checks locally and finish with a short summary. Do not start other work.
`;
}
