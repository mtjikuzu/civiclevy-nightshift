# Tirion Task: E1a — Save lifecycle events with each transition

## Working rules

- Work **only in your current directory** (the worktree the crew created for you). It is your working directory for the entire task.
- **Never** create git worktrees or branches. **Never** write, create, or modify files outside your current directory.
- Do not run `git worktree`, `git branch`, `git checkout -b`, or any command that mutates repository state outside your current directory.
- All commands (build, tests, linters) must be run from your current directory.

## Spec and doc files to read

No spec or doc markdown files were provided for this item. Treat the backlog item text below and the existing codebase as the source of truth. Do not invent or rely on spec/doc paths.

**Backlog item E1a: Save lifecycle events with each transition**

Append a versioned CloudEvents 1.0 record to a PostgreSQL outbox in the transaction that writes transition history. Give each event a stable id, subject, and sequence so separate steps in one revision remain distinct. Out of scope: delivery and changing allowed transitions.

Dependencies: R14b.

## Task scope

Implement the persistence half of lifecycle event emission:

1. When a lifecycle transition is committed, append one CloudEvents 1.0 record per transition step to a PostgreSQL outbox **inside the same transaction** that writes the transition history row(s). If the transaction rolls back, no outbox row is written.
2. Each outbox record must be a **versioned CloudEvents 1.0** envelope (correct `specversion`, type, source, subject, time, and data payload) serialized/stored in the outbox table.
3. Each event must carry:
   - a **stable, deterministic-format id** that is unique per event step (e.g. derived from the transition identity so separate steps in the same revision get different ids);
   - a **subject** identifying the submission/entity whose lifecycle changed;
   - a **sequence** that orders the events within the revision and keeps distinct steps (e.g. approval vs. completion) distinct even when they share the same revision.
4. Two transition steps committed together (for example, approval and completion in one transaction) must yield two outbox rows in sequence order that share the submitted revision yet have different event ids.
5. Add the outbox schema via a **new** migration. Do not edit any existing migration file.

Build on the existing transition-history write path and the existing domain/event types already in the repository. Reuse current transaction handling helpers rather than opening a separate connection/transaction for the outbox write.

## Out of scope

- Event **delivery** (relay, publisher, HTTP/broker dispatch, retries, dedupe on consumption).
- Changing the set of allowed transitions or the transition state machine.
- Editing existing migrations.

## Required tests

Add tests covering every case below. These are acceptance tests; do not weaken or skip them.

1. **Concurrent approval + completion**
   - *Given* a clear submission,
   - *When* approval and completion commit together in one transaction,
   - *Then* exactly 2 lifecycle events are appended to the outbox, they are ordered by sequence, both share the submitted revision, and their event ids are different.

2. **Illegal transition and rollback safety**
   - *Given* an illegal jump from `Draft` to `Completed`,
   - *When* the transition operation ends,
   - *Then* neither the submission state nor the outbox changes.
   - *Given* a forced failure/rollback during the transaction that writes transition history,
   - *When* the operation ends,
   - *Then* neither the submission state nor the outbox changes (no partial outbox row, no partial state change).

Also add unit/integration coverage for:
- CloudEvents 1.0 envelope correctness (specversion, type, source, subject, time, data).
- Deterministic event id generation: same transition → same id; different steps in the same revision → different ids.
- Sequence ordering when multiple events are appended in one transaction.

Use the repository's existing test database helper for integration tests; the race-enabled test run must use the test database configured by the repo.

## Done criteria

- `gofmt -l .` reports no changes needed for files you touched.
- `go vet ./...` passes.
- `golangci-lint run` passes with **no** new `//nolint` directives and **no** `t.Skip` calls.
- `go test -race ./...` passes using the test database; all new and existing tests are green.
- Package coverage: **≥85% per package**; **≥90% for any new package** you create.
- No existing migration file is modified; the outbox schema arrives as a new migration.
- No `nolint` annotations and no skipped tests.
- All required Given/When/Then cases are implemented as tests.

## Shell rules

- Run all commands from your current directory only.
- Do not `cd` outside the current directory, do not write temp files outside it, and do not touch other worktrees.
- Do not create or switch git branches, and do not create git worktrees.
- Prefer the repository's existing Make/script targets for tests and linting; if running `go test` directly, point it at the repository's configured test database.

## Finish summary

When finished, reply with a short summary containing:

1. What you changed (new migration, outbox write path, CloudEvents envelope, id/subject/sequence generation).
2. How each Given/When/Then case is covered and the test names that cover it.
3. Results of `gofmt`, `go vet`, `golangci-lint`, and `go test -race ./...` (with coverage per package).
4. Confirmation that no existing migrations were edited, and that no `nolint` or `t.Skip` was added.