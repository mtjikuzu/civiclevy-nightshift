# Tirion Task — Backlog Item E1b: Deliver events in order across retries

## Workspace rules (read first)

- You are already inside the item worktree. Work **only** in your current directory.
- Never create git worktrees, never create or switch branches, never run `git worktree`, `git checkout -b`, `git switch -c`, or any command that writes outside the current directory.
- Never write, move, or delete anything outside the current directory (no `~/.config`, no `/tmp` scripts you then source, no edits to a shared module cache).
- Do not modify existing migrations; add new ones only if the schema needs them.

## Spec and doc files

No spec or doc markdown files exist in this worktree. Use this prompt's description and Given/When/Then cases as the specification, and follow the conventions already present in the repository's Go packages, store layer, migration set, configuration, test harness, and test database wiring. Read the existing code before designing anything; do not invent parallel patterns.

## Task scope

Implement ordered, at-least-once delivery of committed change events to each destination, built on the E1a foundation (committed change/event records already persisted). Deliverables:

- **Ordering:** per destination and per subject (order key), committed events are delivered strictly in their committed sequence. A later event for the same order key must not be dispatched while an earlier event for that key is unacknowledged — including while the earlier event is waiting for a retry deadline or has been dead-lettered. Events for different subjects or destinations may proceed independently.
- **At-least-once with retention:** acknowledgements, attempt counts, retry deadlines (next-attempt time), and a dead-letter record after attempt exhaustion are durably retained and queryable after restart. Claiming work for dispatch must be crash-safe: an in-flight claim carries a lease; if the delivering process dies, the claim becomes reclaimable after lease expiry with ordering intact and the event redelivered.
- **Retry policy:** failed attempts are retried with a backoff-derived retry deadline; after the configured maximum (default 3 attempts) the event is moved to dead-letter state, remains visible for recovery (listing/lookup plus a recovery path that can requeue it), and continues to block later events for its order key until it is recovered or otherwise resolved.
- **Receiver-side deduplication:** the local receiver deduplicates by event id. First delivery applies the change and records the id durably; a redelivery of the same id applies nothing and reports the id as acknowledged again. Dedup survives process restart.
- **Integration:** wire the dispatcher into the existing application wiring and configuration (max attempts, retry base/backoff, lease duration, poll interval), using the repository's existing clock/now injection so tests can control time deterministically.

## What to build on

- Reuse the E1a committed-event storage, the repository's existing store/transaction helpers, its error conventions, its logging/metrics hooks if present, and its test database helper. Extend rather than duplicate.
- Add a new numbered migration only if new columns/tables are required; follow the existing naming and numbering exactly.
- Keep public API surface in the package(s) that own delivery, with small interfaces for the sender/receiver so tests can inject fakes.

## Out of scope

- External brokers, queues, or third-party messaging systems.
- Replacing or duplicating joint-risk delivery logic.
- Ordering guarantees across different subjects or across different destinations.
- Changes to existing migrations or to unrelated packages.

## Tests — every case below must exist as an automated test

Implement each Given/When/Then as its own test, named after the case, using the repository's test database harness and a controllable clock:

1. **Order restored after outage and restart** — Given two committed changes queued while delivery is unavailable, when delivery resumes after a process restart, then the receiver applies change 1 before change 2 (assert applied order and that the second was not dispatched before the first was acknowledged).
2. **Lost acknowledgement, duplicate applied once** — Given the acknowledgement for change 1 is lost, when the same event is retried, then the receiver acknowledges that event id again but the change is applied exactly once (assert apply count == 1, ack observed on both attempts, and dedup record present after restart).
3. **Attempt limit and head-of-line blocking** — Given a max-attempts limit of 3, when the third attempt fails, then the event is recorded dead-lettered and remains visible for recovery, and a later change for the same order key is not delivered while the dead-lettered event is unresolved.

Also cover, as separate tests:
- Retry deadline suppresses dispatch until the deadline passes, then the retry fires.
- Lease expiry after a crash-like abandon causes reclaim and redelivery, still in order.
- Recovery/requeue of a dead-lettered event lets the order key drain in order.
- Independence: a blocked or failed subject/destination does not block a different subject or destination.
- Concurrent dispatchers do not claim the same event twice and do not break per-key ordering (run under `-race`).
- Duplicate delivery of an already-applied event id returns success (ack) without reapplication, including after a fresh dispatcher instance starts.

## Done criteria

- `gofmt -l .` produces no output.
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository's configuration; no `//nolint` directives added.
- `go test -race ./...` passes with the test database configured through the repository's documented test-DSN environment variables.
- Per-package statement coverage is at least 85%; any newly created package is at least 90%. Verify with `go test -cover` per package and report the numbers.
- No existing migration file is edited. No `t.Skip`, no skipped tests, no disabled tests, no build tags that exclude tests.
- All three Given/When/Then cases and every additional test listed above exist and pass.

## Shell rules

- Run commands from the current directory; one command at a time; no background daemons left running.
- Use only the test database via the existing test-DSN environment variables. Do not touch any other database. Clean up the rows/schemas you create; never drop shared schema objects or reset the shared test database.
- Do not fetch new modules unless strictly required; if you must, use the existing module cache and avoid network access otherwise.
- Never run git commands that mutate branches or worktrees. `git status` and `git diff` are fine.

## Finish summary

Report, briefly: what you implemented (schema, delivery/claim logic, retry and dead-letter handling, receiver dedup, wiring), the exact test names covering the three Given/When/Then cases plus the extra tests, the commands you ran with their outcomes, and the per-package coverage numbers. Note any deviation from this prompt.