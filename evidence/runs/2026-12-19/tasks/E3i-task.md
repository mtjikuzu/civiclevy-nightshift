# Task: E3i — Deliver dated resumption to Filing

You are working in a Go + PostgreSQL repository. Work **only in your current directory**. Do not create git worktrees or branches, and do not write any files outside the current directory.

## Spec and doc files to read

No spec or doc markdown files are present in this worktree. Treat this task description, the Given/When/Then cases below, and the existing code in the repository as the authoritative requirements. If you find that a spec or doc file is genuinely absent, do not invent one; instead rely on the existing code, event schemas, and migration history already in the worktree.

Before writing code, inspect the repository to locate:
- the approved resumption event produced by E3d / delivered to Filing (its type, payload fields, and the transport/consumer pattern used by Filing),
- the existing Filing schedule / projection code from E1b (store interfaces, migration patterns, projection keying conventions, and how Filing consumes events),
- the existing test helpers for the PostgreSQL test database and event fixture construction.

## Task scope

Consume the **approved resumption event** in a **local Filing schedule projection keyed by (type, period)**.

Requirements:
1. Add a consumer/handler in Filing that accepts the approved resumption event and applies it to a local projection.
2. The projection must be keyed by resumption **type** and **period** (for example `(type, period)` as a natural/composite key) so that a resumption for VAT in a given period produces exactly one entry per due period.
3. When a resumption has an effective date (e.g. 1 July), the projection must start at that effective period and must **not** modify or add entries for earlier periods (e.g. June). Historical periods remain untouched.
4. The operation must be **idempotent** across delivery and restart: if the same effective period arrives again (duplicate delivery, or replay after a process restart), no second entry for that period may appear.
5. Reject **stale instructions**: a resumption instruction for a period that is not valid relative to the projection's current state (for example, an effective period earlier than an already-applied resumption for the same type, or a stale/older instruction arriving after a newer one) must be rejected and must not alter the projection. Rejection should be an explicit, testable error/outcome, not a silent no-op, except where the duplicate is an exact replay of an already-applied effective period (which is idempotently ignored).
6. Preserve historical periods across **replay** of the event stream: replaying the events must yield the same projection state, with earlier periods unchanged.
7. Persist the projection using the repository's existing PostgreSQL migration conventions. Do **not** edit any existing migration file; add new migrations if schema changes are required.

## What to build on

- Use the existing Filing event consumption/entry-point pattern rather than introducing a parallel transport.
- Reuse the existing store/repository and projection conventions in Filing; extend them instead of duplicating them.
- Reuse existing test database setup and event fixture helpers.
- Keep the change focused: a handler/consumer, projection model + persistence, and tests.

## Out of scope

- Calculating return amounts or any monetary computation.
- Producing or re-emitting the approved resumption event (that belongs to E3d).
- UI/API endpoints beyond what is required to exercise the consumer and projection.
- Backfilling or reconciling unrelated projections.

## Tests: implement every Given/When/Then case

Write tests for all of the following, in addition to unit tests for the projection logic:

- **Given** suspended VAT resuming on 1 July, **when** the approved resumption is delivered twice, **then** the projection starts in July with 1 entry per due period and there is no change to June.
- **Given** 1 existing July entry, **when** the same effective period arrives after restart, **then** no second July entry appears.

Also cover, with tests:
- stale instruction rejection for a period not valid relative to the projection's current state,
- historical period preservation across replay of the event stream,
- concurrent or repeated delivery paths where applicable, ensuring idempotency holds.

Tests must exercise the real PostgreSQL test database (not mocks only) for persistence and idempotency behavior.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run` passes with no new issues.
- `go test -race ./...` passes with the test database available (use the repository's documented test database environment/setup; do not skip DB-backed tests).
- Package coverage is at least **85%** for each touched package, and at least **90%** for any new package introduced by this task.
- No existing migration files edited; any schema change is a new migration.
- No `//nolint` directives added, and no `t.Skip` added to tests.
- All Given/When/Then cases are implemented as tests.

## Shell rules

- Run all commands from your current directory; do not `cd` outside it.
- Do not create git worktrees, branches, commits, or tags.
- Do not write, move, or delete files outside the current directory.
- Do not run destructive database commands against anything other than the designated test database; recreate/reset only the test database using the repository's existing test setup.

## Finish

When complete, provide a short summary: files changed or added, the projection key and idempotency/staleness rules implemented, how the two Given/When/Then cases are covered, and the results of `gofmt`, `go vet`, `golangci-lint`, race tests with the test database, and coverage per package.