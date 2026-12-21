# Tirion Task — E1d: Deliver clearance tasks through the outbox

You are working inside the item worktree. Your current directory **is** the repository. Work only in the current directory. Never create a git worktree or a branch, never `cd` out of the current directory, and never write files outside it.

## Spec and docs to read first

No spec or doc markdown files were found in this worktree. Do not go looking for them and do not create them. The authoritative requirements for this item are this prompt plus the existing code for the outbox and clearance task work landed by dependencies E1c and E1b. Read that code before designing anything: the transactional outbox writer/publisher, the consumer dispatch and acknowledgement path, the dead-letter queue handling, the notice transaction boundary, and the clearance task model (including credit refund tasks and their destination routing).

## Task scope

Deliver clearance tasks through the existing transactional outbox, end to end and entirely within the process boundary:

1. **Versioned task event appended in the notice transaction.** When a notice transaction produces clearance tasks (including credit refund tasks), append a corresponding versioned task event to the outbox *inside that same database transaction*, so the task and the outbox event commit or roll back together. The event payload must carry an explicit schema version field and stable identifiers (task id, destination, idempotency/dedup key, ordering key, and the task payload). Reject or fail clearly on an unsupported version rather than guessing.
2. **Destination routing for local consumers.** Route each event by its destination to exactly one local consumer: Filing, Accounting, Refunds, Audit, Enforcement. Routing must be a closed set: an unknown or missing destination is an error, not a silent drop. Each consumer is a local in-process handler behind the existing consumer interface — no network hops.
3. **Retry until acknowledged.** A delivery is only complete when the consumer acknowledges it with the same key that was delivered. Failed or unacknowledged deliveries are retried (bounded attempts, backed off) until acknowledged. Retries must be safe: the same idempotency key is re-presented, and a consumer that recognizes the key applies the effect at most once.
4. **Dead-letter queue recovery with order preservation.** Deliveries that exhaust their attempts move to the dead-letter queue. Provide the recovery path that re-enqueues exhausted deliveries with the **same key** they originally carried and restores them to the stream so that per-ordering-key ordering is preserved: a recovered event must not be delivered ahead of an earlier event for the same ordering key that has not yet been acknowledged.
5. **Tests for both Given/When/Then cases** plus the supporting behaviour described below.

## What to build on

Build on the outbox table, publisher loop, consumer dispatch and ACK bookkeeping, dead-letter queue, and migration set that already exist from E1c and E1b. Extend them; do not fork them or introduce a second parallel outbox. Reuse the existing transaction helper for the notice transaction so the append is genuinely part of it. Reuse the existing consumer interface and acknowledgement mechanism. Reuse the existing clearance task and refund task types rather than introducing duplicate domain structs. If the existing code is missing a piece the item needs, add it in place and keep the existing callers working.

## Out of scope

- External brokers of any kind (no Kafka, NATS, SQS, AMQP, Redis streams, or any network transport).
- Ledger entries and any accounting postings beyond handing the task to the local consumer.
- New HTTP APIs or UI changes.
- Editing or adding new migrations unless a genuinely missing column or table makes the item impossible without it; if you believe you need a migration change, stop and report it instead.
- Rewriting unrelated packages or reformatting untouched code.

## Required test cases

Every Given/When/Then below must exist as an automated test that runs against the real test database under `-race`.

- **Given** 1 credit refund task for Accounting, **when** the commit rolls back, **then** no task or refund event survives.
  Assert on persisted rows: no clearance task row, no refund event, and no outbox task event for that unit of work. Drive it through the real notice transaction with a deliberate failure before commit.
- **Given** 1 committed refund task, **when** Accounting loses its first acknowledgement and delivery resumes, **then** it applies the task once and acknowledges the same key.
  Make the first ACK disappear (e.g. ACK recorded against nothing / connection dropped before commit) and let delivery resume; assert the Accounting consumer's applied-effect count is exactly 1 and the acknowledgement carries the original key.

Also test:

- The outbox event is appended in the same transaction as the task: a successful commit leaves both the task and exactly one event; a rolled-back commit leaves neither.
- The event payload carries the version field, and the reader rejects an unknown version with a clear error.
- Routing sends each destination to exactly its own consumer (Filing, Accounting, Refunds, Audit, Enforcement), one consumer per event, and an unknown destination fails loudly.
- Retry-until-acknowledged: a consumer that keeps failing is retried with the same key up to the attempt limit, and an eventual acknowledgement ends the retries.
- Dead-letter queue: an exhausted delivery lands in the DLQ, and recovery re-enqueues it with the same key, after which the consumer applies it once.
- Order preservation: with two events sharing an ordering key where the first is dead-lettered and recovered, the second is not delivered before the recovered first is acknowledged.

## Done criteria

- `gofmt -l .` prints nothing for the code you touched.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with the repo's existing configuration.
- `go test -race ./...` passes against the real test database (use the repo's existing test-DB environment variable/helper; do not mock the database in the cases above).
- Coverage: at least 85% for every package you changed, and at least 90% for any package you create.
- No migration file is edited, added, or renumbered.
- No `//nolint` directives and no `t.Skip` calls are introduced.
- No new external dependency is added for messaging.

## Shell rules

- Run everything from the current directory; do not create branches, worktrees, or clones.
- Never write outside the current directory.
- Prefer targeted test runs while iterating, then run the full suite at the end.
- If a command hangs or a test stalls, re-run it with a bounded timeout rather than leaving it running, and report the stall.
- If the test database is unreachable, report that instead of substituting mocks.

## Finish

Finish with a short summary covering: what you changed and where, how the append-inside-the-notice-transaction is guaranteed, how routing and ACK-key reuse work, how DLQ recovery preserves order, the exact commands you ran and their results, the per-package coverage numbers, and anything you deliberately left out or want the reviewer to decide.