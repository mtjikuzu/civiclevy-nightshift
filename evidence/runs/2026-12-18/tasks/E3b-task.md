# Tirion task — Backlog item E3b: Clear and suspend one tax type

## Workspace rules (read first)

- Work only in your current directory. It is already the item worktree checked out for this task.
- Never create a git worktree, never create or switch branches, never run `git checkout -b`, `git worktree add`, or any equivalent.
- Never write, create, or modify files outside the current directory.
- Do not edit existing migrations; add a new migration only by appending to the existing sequence if one is genuinely required for E3b state.
- No `//nolint` directives and no `t.Skip` anywhere in the code you add.

## 1. What to read before coding

No spec or doc markdown files exist in this worktree, so the item description above and the existing code are your specification. Before changing anything, read in the repository:

- The tax-type lifecycle code and state machine delivered by E3a (domain types, states, transitions, validation, service and persistence for a single tax type), plus its existing unit and integration tests.
- The existing persistence/transaction pattern (repository + `pgx`/`database/sql` usage, unit-of-work or transaction helper, error taxonomy, how new tables are added) and the existing migration sequence to see how tables and constraints are declared.
- The existing adapter/port pattern: local adapters that other modules expose (anything that already answers questions about open cases, returns, balances, notices, payments, notifications, task assignment, filing). If an equivalent port already exists, reuse it; if not, declare a new port interface in the domain package and implement it as a local adapter in the same style as existing adapters.
- The existing notification, task-assignment, filing-instruction, refund, and collection constructs — extend or reuse them instead of inventing parallel ones.
- The test harness: how the test database is provisioned and gated, how integration tests are structured, how clocks/time are injected.

## 2. Task scope

Implement E3b: opening and clearing a pending **suspension case** for exactly one tax type, ending in that tax type becoming **Suspended**.

### Domain model

- A `SuspensionCase` (name as fits the repo's conventions) is opened for a single target tax type when a supervisor approves the suspension request. It is pending until a separate final check clears.
- Case lifecycle: opened (pending checks) → checks running/recorded → blocked (if any check fails or escalates) → cleared → independent final approval → executed (tax type Suspended). Rejection or withdrawal closes the case without suspending.
- A case is bound to exactly one tax type. Executing it transitions **only** that tax type.

### Locking while pending

While a suspension case is pending for a tax type:

- Block conflicting maintenance (changes to the tax type's configuration/registration data) and transfers (any operation that would move the tax type or its taxpayers/obligations to another type or owner).
- Allow corrections (amendment/repair operations) and payments (payment recording, allocation, credit application) to proceed unchanged.
- Enforce this as a domain guard returning a typed error, and back it with a database constraint/unique index so a concurrent writer cannot slip past. Both layers must be tested.

### The three checks (through local adapters)

Each check is a separate port with a local adapter implementation and must be individually queried, recorded on the case with its outcome and timestamp, and re-evaluated before final approval:

1. **Open cases** — other open cases on the target tax type that conflict with suspension.
2. **Unposted returns** — returns for the tax type that are not yet posted/processed.
3. **Balances** — outstanding balances for the tax type.

### Escalation and 30-day enforcement rules

- **Unposted return escalation:** if a return is unposted and remains unprocessed beyond **2 business days** of its unposted timestamp, raise an escalation notification to the processing manager and keep the case's final approval blocked. Business-day arithmetic must be a pure, injectable function (weekends and any holiday set the repo already models are excluded) — no `time.Now()` inside domain logic.
- **Unpaid debit escalation:** when an unpaid debit exists and **30 days** have passed since the payment notice date, create exactly **1** enforcement task for Enforcement (idempotent — repeated evaluation must not create duplicates), and the tax type stays pending (it must not be suspended).

### Balance routing

When the balances check resolves:

- A **credit** balance routes to a refund instruction/request.
- A **debit** balance routes to a collection instruction/case.

Routing records the instruction and its target; it does not move money.

### Final check and effects

- Final approval requires a **separate, independent checker** (a different actor from the supervisor who opened the case). Same-actor approval is rejected with a typed error.
- Final approval is also refused while any check is failing, escalated, or stale relative to the case's recording rules.
- On successful execution: only the target tax type becomes `Suspended`; the tax type's owner is notified; Filing receives a pause instruction for that tax type. Both are recorded through the existing notification/filing ports.

### Concurrency and persistence

- Executing a case must be atomic: the case state change, the tax-type transition, the owner notification, and the filing pause instruction commit together or not at all.
- Guard against double execution and against two concurrent final approvals for the same case (row lock, unique index, or optimistic version — match the repo's existing pattern).

## 3. What to build on

- E3a's tax-type lifecycle, state definitions, transition guards, repository, and error types. Extend them; do not duplicate the state machine.
- The repo's existing transaction/unit-of-work helper and error taxonomy, so domain errors map consistently to HTTP/transport responses.
- The repo's existing ports-and-local-adapter convention for cross-module queries; keep the domain package free of infrastructure imports.
- The repo's existing notification, task assignment, filing instruction, refund, and collection constructs.
- The repo's existing test database harness and clock injection; reuse the fixture builders already present.

## 4. Out of scope

- Any ledger write or accounting posting.
- Parent-level suspension (suspending a parent or a group of tax types).
- Actually executing refunds or collections, or moving funds — only routing/instruction creation.
- Actually pausing filing inside the filing system — only emitting the pause instruction.
- Changing E3a's existing states or transitions beyond what E3b needs.
- Editing existing migrations.

## 5. Tests — every Given/When/Then case, plus supporting coverage

Each of the three item cases must exist as its own named test, asserting the exact outcomes stated.

1. **Escalation blocks final approval**
   - Given a tax type with exactly 1 unposted return whose unposted timestamp is older than 2 business days, when the suspension case evaluates its checks, then the processing manager receives exactly 1 escalation notification and final approval remains blocked (an independent checker's approval attempt fails with the blocking error, and the tax type is not Suspended).
   - Also assert the boundary: a return unposted at exactly 2 business days, or 2 calendar days spanning a weekend that is still within 2 business days, does not escalate.

2. **Unpaid debit drives enforcement and keeps the type pending**
   - Given an unpaid debit of 100 with a payment notice dated 30 days ago, when the case evaluates its checks, then Enforcement receives exactly 1 task and the tax type remains pending (not Suspended); re-running evaluation creates no second task.
   - Also assert 29 days does not create a task.

3. **Happy path suspends only the target**
   - Given all 3 checks clear (no conflicting open cases, no unposted returns, balances resolved and routed), when an independent checker approves, then only the target tax type becomes `Suspended`, the owner is notified, and Filing receives a pause instruction. Assert sibling tax types are untouched.

Additional tests required:

- Supervisor approval opens the pending case; the case is bound to exactly one tax type.
- Same actor as opener cannot be the final checker; an independent actor can.
- Final approval refused while any check is unrecorded, failing, or escalated.
- Locking: conflicting maintenance and transfer operations are rejected while the case is pending; corrections and payments succeed while the case is pending; both behaviors verified after the case closes/rejects.
- Balance routing: credit produces a refund instruction, debit produces a collection instruction; no ledger write occurs.
- Atomicity: a failure while recording the notification or filing instruction rolls back the case execution and leaves the tax type unsuspended.
- Concurrency: two concurrent final approvals result in exactly one execution and one `Suspended` transition (integration test against the test database).
- Rejection/withdrawal closes the case with no suspension and no notifications/instructions.
- Business-day helper unit tests covering weekends and holidays, with an injected clock.

## 6. Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository's config; no new `//nolint` directives.
- `go test -race ./...` passes against the test database. Integration tests must run, not skip; no `t.Skip`.
- Coverage: at least **85%** per package in every package you touched, and at least **90%** in any new package you create.
- No existing migration edited; any new migration is additive and applied cleanly from scratch and from the current schema state.
- Domain package contains no infrastructure imports; all cross-module reads go through port interfaces with local adapter implementations.
- No wall-clock calls inside domain logic; time and business-day arithmetic are injected.

## 7. Shell rules

- Run commands from the current directory only.
- Never write outside the current directory.
- Never create git worktrees or branches.
- Do not amend, rebase, or force-push; leave your work committed on the current branch of this worktree as normal.

## 8. Finish summary

When done, reply with a short summary: the suspension-case lifecycle and states you added, the ports/adapters you introduced or reused, the locking and concurrency mechanism, how the three item cases map to named tests, the migration added (if any), and the final `gofmt`, `go vet`, `golangci-lint`, race-test, and per-package coverage results.