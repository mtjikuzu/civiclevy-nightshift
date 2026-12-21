# E1c — Route and escalate cross-module tasks

You are working in the Tirion repository. Your current directory is the item worktree. Work only in the current directory. Do not create git worktrees or branches, do not run `git worktree`, `git branch`, or `git checkout -b`, and never write files outside the current directory.

## Read first

No spec or doc markdown files were found in this worktree, so there is nothing to read from a spec directory. Instead, read the existing code in the current directory to ground the work: the case/clearance domain from E1b (case commit path, retry/idempotency key handling), the outbox package and its transactional insert helper, the daily/background job runner and how existing jobs are registered, the migrations directory and the numbering of the latest migration, and the existing HTTP/handler and test-database helpers. Note the conventions those packages use for error wrapping, context handling, logging, metrics, and integration test setup, and match them.

## Task scope

Extend the case/clearance flow so that cross-module work is routed as task notices and overdue notices are escalated through the outbox.

1. **Task notice queue.** Add a persistent task-notice record (new migration, next sequential number in the existing migrations directory; shape: owning case, destination such as Accounting, action such as refund, idempotency key, pack deadline, acknowledgement state, escalation state, timestamps). The idempotency key is derived from the case and the caller's retry key plus destination and action, and is enforced unique at the database level. Enqueueing a notice must happen in the same transaction as the case commit that requires it, so a retried commit either creates the notice once or returns the already-recorded notice. Link every notice back to its case.
2. **Pack deadline.** Compute the notice deadline from the pack's SLA duration at enqueue time (a 2-day deadline is the reference case) and store it as an absolute timestamp; do not recompute it lazily at read time.
3. **Acknowledgement.** Expose a way for the destination module to acknowledge a notice (a service method, plus the handler on the existing HTTP surface if the surrounding code exposes task endpoints). Acknowledgement records the time once and is idempotent: acknowledging twice succeeds without changing the first timestamp, and acknowledging an already-escalated notice still records acknowledgement without retracting the escalation.
4. **Escalation job.** Add a daily job that finds notices whose deadline has passed and that are not acknowledged and not yet escalated, and for each one emits an escalation message through the outbox in the same transaction that marks the notice escalated. The escalation outbox message must carry a stable per-notice idempotency key so re-running the job, or crashing between the outbox insert and the mark, can never emit a second escalation. Register the job with the existing job runner and make repeated runs at the same or a later instant safe.
5. **Queries and metrics.** Provide the read path the job and handlers need (due-and-unacknowledged selection bounded by deadline) and counters/log lines consistent with the existing observability style, without changing existing metric names.

## Build on

Reuse the E1b case commit path, the existing retry-key handling, the existing transactional outbox writer, the existing job registration mechanism, the existing migration tooling, and the existing test-database harness. Prefer extending those packages over introducing parallel abstractions; do not duplicate outbox-writing logic. No new third-party dependencies unless already present in the module's dependency file.

## Out of scope

Deciding whether a case requires clearance, deciding that a refund is due at all, and processing payments. This item only routes and escalates the resulting task notices. Do not add refund execution, ledger postings, or destination-module business logic, and do not change the behaviour of existing case decisions.

## Required test cases

Write each of these Given/When/Then cases as an automated test (integration tests against the test database where persistence or transactions matter):

**Case 1 — idempotent routing of a refund task**
- Given a clearance case requiring a refund,
- When the case commits twice under the same retry key,
- Then Accounting receives exactly 1 logical refund task, and that task is linked to the case.

**Case 2 — single escalation of overdue unacknowledged work**
- Given a task notice with a 2-day deadline and 2 tasks due at that deadline,
- When the daily job runs twice at the deadline,
- Then only the unacknowledged task escalates, and it escalates exactly once.

Also cover, with tests: acknowledgement before the deadline suppresses escalation; acknowledgement after escalation keeps the escalation; the outbox escalation message carries a stable per-notice key and is inserted in the same transaction as the escalated mark; a retried enqueue returns the existing notice rather than failing on the unique constraint; a job run before the deadline escalates nothing.

## Done criteria

- `gofmt -l .` reports no unformatted files.
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository's existing config, with no edits to that config.
- `go test -race ./...` passes, with integration tests running against the repository's configured test database.
- Statement coverage is at least 85% per package touched and at least 90% for any new package; report the measured numbers.
- No existing migration file is edited; the new migration is purely additive and numbered after the latest existing one.
- No `//nolint` directives and no `t.Skip` calls are added.
- Existing tests still pass without modification.

## Shell rules

- Run every command from the current directory using relative paths.
- Never create a worktree or branch, never check out another branch, never commit, and never touch files outside the current directory.
- Do not modify files outside your change's scope, including CI config, lint config, or dependency files unless a genuinely new dependency is unavoidable (it should not be).
- Run integration tests only against the test database configured by the repository's existing test environment variable; never point tests at a shared or production database.
- Do not fetch new dependencies from the network; work with the module's existing dependencies and the standard library.
- Prefer `go test -race` over `-count=1`-style re-runs; if a test is flaky, fix the cause rather than retrying.

## Finish summary

When done, reply with a short summary: what you added (queue table and migration, enqueue path, acknowledgement path, daily escalation job and its registration), where the two required cases are tested, the exact commands you ran and their results, the per-package coverage numbers, and anything you deliberately left out of scope.