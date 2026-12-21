# Task: E3g — Run suspension escalations each day

You are working in the repository worktree that is already your current directory. Work only in this directory. Do not create git worktrees or branches, and do not write anything outside the current directory.

## 1. Read first

No spec or documentation markdown files exist in this worktree, so the authoritative requirements for this item are the text below. Do not assume any other document exists, and do not invent file paths:

> **E3g: Run suspension escalations each day** (source: roadmap; dependencies E3f, E1d)
>
> Recheck pending Audit and Enforcement cases, returns and balances on the daily run. Notify the return officer on first unposted return, the manager after 2 business days and the owner on debit. Reuse the existing refund and day 30 enforcement tasks with durable delivery. Outside scope are posting returns and collecting money.

Before writing code, read the existing code in the worktree that already implements the pieces this item builds on. Find them by searching the repository (do not guess paths): the daily/scheduled run entry point and its existing per-day tasks, the Audit and Enforcement case models and their statuses, the existing refund task producer, the existing day-30 enforcement task producer, the durable task/outbox delivery mechanism those tasks use, the business-day/calendar helper if one exists, and the suspension-blocking rule that reads Enforcement case state. State briefly in your finish summary what you found and what you reused.

## 2. Task scope

Extend the daily run so that, on each day's run, it rechecks pending Audit and Enforcement cases, returns, and balances and produces escalations through the existing durable delivery mechanism:

1. **Unposted return recheck.** For each return that is still unposted:
   - On the *first* detection, notify the return officer exactly once — one task for the officer.
   - When 2 *business* days have passed since that first detection and the return is still unposted on a subsequent daily run, escalate once to the processing manager — one escalation task for the manager.
   - Repeating the daily run after the escalation must not create additional duplicate tasks or escalations; delivery must be idempotent and restart-safe through the existing durable task/outbox machinery, not through in-memory state.
2. **Debit/balance recheck.** For each unpaid debit, reuse the existing day-30 enforcement task behaviour: when day 30 arrives after the payment notice, ensure Enforcement receives exactly one task, delivered durably, and that suspension remains blocked for that case (i.e. the suspension-blocking rule still holds; do not unblock it).
3. **Reuse, do not duplicate.** The refund task and the day-30 enforcement task already exist (E3f/E1d). Call into or extend their existing producers so the new escalations flow through the same durable delivery path and the same task types/records; do not introduce a parallel notification or queue mechanism, and do not create new migrations for concepts that already exist. If a schema change is genuinely required, add a *new* migration file; never edit an existing migration.
4. **Business-day arithmetic.** The 2-business-day threshold must be computed by business days, not calendar days, using the repository's existing business-day/calendar helper if one exists. If none exists, implement a small, well-tested helper in the package that owns the daily run.

The daily run must be safe to run repeatedly and concurrently with itself for the same day: the observable outcome after N runs on the same state must equal the outcome after 1 run.

## 3. Out of scope

- Posting returns.
- Collecting money or marking debits paid.
- Unblocking suspension (suspension must remain blocked).
- Changing the existing refund task or day-30 enforcement task semantics beyond wiring them into the daily recheck.
- Any new scheduler framework or queue; reuse what is already there.

## 4. Tests — every case is required

Write these Given/When/Then cases as Go tests against the test PostgreSQL database, plus the supporting tests listed below.

- **Given** 1 unposted return, **when** 2 business days pass and the next daily run repeats, **then** the officer has 1 task and the processing manager has 1 escalation.
- **Given** 1 unpaid debit, **when** day 30 arrives after the payment notice, **then** Enforcement receives 1 task and suspension remains blocked.

Supporting tests you must also write:
- Running the daily run twice on the same day produces the officer task once and the manager escalation at most once (idempotency).
- A return unposted for fewer than 2 business days does not escalate to the manager, and a span crossing a weekend is counted in business days.
- An already-posted return produces no officer task and no escalation.
- A paid/settled debit past day 30 produces no new Enforcement task.
- Durable delivery survives a restart: the task is delivered after the process/transaction boundary the existing mechanism uses (e.g. an outbox row committed with the escalation is picked up by the existing delivery worker).

Assertions must be on persisted state (task rows, case state, suspension-blocked status), not on log output. No test may use `t.Skip`, and no production or test code may use `//nolint`.

## 5. Done criteria

- `gofmt -l .` reports no files (format everything you touched).
- `go vet ./...` passes.
- `golangci-lint run` passes with zero findings, with no added `nolint` directives and no disabled linters.
- `go test -race ./...` passes against the test PostgreSQL database (use the repository's existing test-database setup/environment; do not point tests at a developer or production database).
- Test coverage is at least 85% for every package you modified and at least 90% for any package you newly created, measured with the repository's existing coverage command over the test database.
- No existing migration file is edited; any needed schema change is a new migration file with the next sequential name.
- No `t.Skip`, no `nolint`, no commented-out assertions, no tests that assert only on logs.

## 6. Shell and environment rules

- Run all commands from the current directory. Do not `cd` outside it.
- Do not create git worktrees, branches, tags, or commits outside the normal working tree; do not push.
- Do not install global tooling or modify files outside the current directory (no edits to `$HOME`, `/etc`, or shared caches beyond normal Go/lint caches).
- Use the repository's existing Make/task targets or documented commands for lint, test, and coverage; read the repository root configuration to find them rather than guessing.
- Never drop, truncate, or migrate a database other than the dedicated test database configured for the test suite.
- If a command needs network access and is not already vendored/cached, report it instead of working around it.

## 7. Finish summary

End with a short summary (a handful of lines) stating: what existing daily-run, case, task, delivery, and calendar code you reused; which new or changed functions implement the officer/manager/owner escalations and the day-30 recheck; the test names covering the two required Given/When/Then cases; the exact commands you ran for gofmt, vet, lint, race tests, and coverage with their pass/coverage results; and confirmation that no migration was edited, no `nolint` or `t.Skip` was added, and nothing was written outside the current directory.