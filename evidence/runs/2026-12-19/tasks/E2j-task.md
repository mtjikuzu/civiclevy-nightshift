# Tirion Task — E2j: Deliver year end changes to Filing

You are working in the worktree already created for this backlog item. Your current directory **is** the repository worktree. Work only inside it.

## Shell and workspace rules

- Work only in your current directory. Never create git worktrees or branches.
- Never write, create, or modify any file outside your current directory.
- Do not run `git checkout`, `git switch`, `git reset --hard`, or any command that changes branches or discards work.
- Do not create, edit, or renumber existing migrations.
- Do not add `//nolint` directives and do not use `t.Skip`. If a test cannot pass, fix the production code.
- Use the test PostgreSQL database already configured for this repository (see the repository's existing test harness conventions in the code you find in the worktree) for any test that needs a database.
- Run `gofmt -l .`, `go vet ./...`, `golangci-lint run`, and `go test -race` over the affected packages before finishing.

## Spec and doc files

No spec or doc markdown files were found in this worktree, so there is nothing to read from the docs tree. Use this task description and the existing code in the worktree as your source of truth. Do not invent or reference documentation files that do not exist.

Before writing code, read the existing code in the worktree that implements:

- the year end change request lifecycle and its approval step (dependency **E2g**),
- the ordered outbox used to publish domain events,
- the Filing consumer / Filing instruction handling,
- the taxpayer revision concept and how revisions are recorded on the year end request and the taxpayer.

Understand the existing naming, event envelope shape, outbox ordering guarantees, consumer idempotency, and replay mechanics before designing your change.

## Task scope

Deliver approved year end changes to Filing through the ordered outbox, carrying the **old period end date**, the **new period end date**, and the **taxpayer revision**, and prove that the local Filing consumer receives the transitional period instruction it needs for a stub period.

Concretely:

1. **Bridge approval to the outbox.** When a year end change request is approved, the system must emit an ordered outbox event that captures the year end change: the previous (old) year end date, the new year end date, and the taxpayer revision at the time of approval. Use the existing outbox mechanism and ordering semantics rather than introducing a parallel delivery path. The event must be durable and published atomically with the approval state change so that a rolled-back approval leaves no event to publish.

2. **Consume it in the local Filing consumer.** The local Filing consumer must handle that event and produce the transitional period instruction for Filing, derived from the old and new dates and the taxpayer revision. The instruction must be idempotent under replay: replaying the same outbox event must not produce a duplicate instruction.

3. **Rollback behaviour.** If the approval transaction rolls back, no outbox event is committed and the local Filing consumer must receive zero instructions.

Keep the change minimal and consistent with the patterns already used for other outbox events and consumers in this repository. Do not add new infrastructure where an existing mechanism fits.

## Build on

- The E2g approval flow and its persistence of the year end change request.
- The existing ordered outbox table/queue, its ordering key, and its publisher/replay behaviour.
- The existing local Filing consumer(s) and how they assert received instructions in tests.
- Existing test helpers for database setup, transaction rollback, and outbox replay.

## Out of scope

- Assessment and tax calculation of any kind.
- Any changes to Filing external integrations beyond the local consumer.
- New migration columns or tables unless strictly required; if a migration is absolutely required, add a new migration with a new number and never edit an existing one.
- Documentation files.

## Required test cases

Write these as automated tests covering the exact Given/When/Then behaviour. Both must run against the test database and must be race-safe.

- **Given** a year end change from 28 February to 31 December, **when** the change request is approved and the outbox event is replayed through the local Filing consumer, **then** Filing receives exactly 1 instruction and that instruction carries both dates (old 28 February, new 31 December) for the stub period, along with the taxpayer revision.

- **Given** the same change from 28 February to 31 December, **when** the approval rolls back (the approving transaction is rolled back), **then** the local Filing consumer receives 0 instructions.

Also cover replay idempotency: replaying an already-consumed event must not create a second Filing instruction.

## Done criteria

- `gofmt -l .` reports no files needing formatting.
- `go vet ./...` passes.
- `golangci-lint run` passes with no new findings.
- `go test -race ./...` passes, including the tests above against the test PostgreSQL database.
- Test coverage is at least **85%** per affected package, and at least **90%** for any package newly introduced by this item.
- No existing migration files are edited; no `//nolint` directives; no `t.Skip`.
- The implementation only touches files inside the current directory.

## Finish summary

End your response with a short summary covering: what you built, the events and consumer behaviour you added or changed, the tests you added, the commands you ran with their results, and any follow-ups or open questions for the crew.