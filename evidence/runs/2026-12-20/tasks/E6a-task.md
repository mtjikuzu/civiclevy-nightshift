# Tirion task: E6a — Register a proven liability on an officer's request

## Orientation and working rules

- You are in the item's worktree, which is your current directory. Work **only** in this directory.
- Never create git worktrees or branches. Never write, generate, or cache anything outside the current directory (no `~/go`, no `/tmp/...` outside the worktree, no global config changes).
- Do not run `git checkout`, `git switch -c`, `git worktree add`, or any branch-creating command. Commit-free local edits and normal `go test`/`go build` execution inside the worktree are all you need.
- Use a test PostgreSQL database for integration tests. Read how existing tests obtain the test DSN (env var or test helper) and reuse that mechanism; do not hard-code credentials and do not modify CI or docker files beyond what is strictly required for the tests you add.
- Do not add `//nolint` directives, do not call `t.Skip`/`t.Skipf` (except where an existing suite already skips conditionally — do not add new skips), and do not edit, reorder, or delete any existing migration file.

## Spec and documentation to read first

No spec or doc markdown files exist in this worktree. Do not invent or reference spec paths. The authoritative behaviour for this item is the backlog description and the Given/When/Then cases below, plus whatever existing tests, package comments, and code conventions you find in the repository. Before writing code, spend time reading the existing implementation of:

- assisted/compulsory capture (the E1c work this item depends on) — how an officer-initiated registration request is modelled, validated, persisted, and approved;
- the taxpayer/TIN and registration/obligation-type model (how a taxpayer is identified, how registration types are linked, what "type" means for an existing taxpayer);
- the approval/authorisation mechanism (who may approve, four-eyes / independent-approval rules, and how an approval decision is recorded);
- the notice queue/outbox and how a formal notice is queued and later dispatched to an owner;
- the Filing outbound integration (how a taxpayer's approved start date is sent to Filing, retry/idempotency semantics);
- the migrations directory so your schema follows the established naming, ordering, and constraint conventions.

## Task scope

Extend assisted capture so it can register a **proven liability** on an officer's request, end to end:

1. **Compulsory source, evidence, and statutory start date.**
   - An officer-initiated (compulsory) registration request must carry a required liability **source** (why the system is compelling registration, e.g. evidenced turnover), a required **evidence** reference/attachment descriptor, and a required **statutory start date**.
   - Each of these is compulsory: a request missing any of them must be rejected with a validation error, and nothing is persisted or queued.
   - The statutory start date is the date from which the registration applies and is the date eventually sent to Filing.

2. **Independent approval gate.**
   - Approval must be independent: the officer who initiated the request must not be able to approve their own request. Attempting to do so is an authorisation/validation failure with no state change.
   - Independent approval is required when the request would register a **new taxpayer** or would add a **new registration type to an existing taxpayer**.
   - On approval, apply the change atomically: create the taxpayer's TIN and the registration type together (or link the new type to the existing taxpayer), record the approval decision and approver, and only commit once all linked effects below are recorded in the same transaction.

3. **Queue the formal notice.**
   - On approval, queue exactly one formal notice for the owner of the taxpayer, containing the registration outcome and the statutory start date.
   - No notice is queued or sent when the request is unapproved, rejected, rejected by validation, or when approval is denied because of the independent-approval rule.

4. **Send the approved start date to Filing.**
   - On approval, send the approved statutory start date to Filing for the taxpayer.
   - Outbound dispatch must be idempotent and retry-safe: a repeated attempt for the same approval must not create duplicate filings or duplicate notices. Follow existing outbox/queue conventions rather than inventing a new transport.

5. **Concurrency and once-only effects.**
   - Approving the same request twice must not create a second TIN, a second registration link, a second notice, or a second Filing message.
   - Guard the once-only guarantees with database constraints/state transitions as well as application checks (unique constraints, conditional updates on status), not only in-memory checks.

Keep the design consistent with how E1c built assisted capture: reuse existing request/approval/outbox abstractions, add fields and constraints rather than parallel machinery, and preserve existing behaviour for non-compulsory assisted capture flows.

## What to build on

- Existing assisted-capture request model, validation layer, service/use-case layer, repository, and HTTP (or other transport) handlers in this repository.
- Existing taxpayer/TIN and registration-type persistence and lookup code.
- Existing approval/authorisation primitives and the audit mechanism used by comparable approval flows.
- Existing notice queue/outbox implementation and its dispatcher.
- Existing Filing integration client/outbox and its retry/idempotency conventions.
- Existing migration files and test helpers (test DB setup, fixture builders, transaction-rolling test harness). Add new migrations in the established sequence; never modify existing ones.

## Out of scope

- Backdating ordinary (non-compulsory) registration requests. Only the compulsory/proven-liability path carries the statutory start date and compulsory source/evidence.
- Creating returns or any return-related work.
- Changes to Filing's own processing beyond sending the approved start date.
- Changes to the notice template system beyond queueing and dispatching the notice this flow requires.
- Any new spec or documentation files.

## Required tests

Write automated tests that cover every case below, at the layer(s) where the behaviour lives (service/use-case tests plus integration tests against the test PostgreSQL database for persistence, transaction boundaries, and outbox effects). Translate them faithfully; do not soften assertions.

**Case 1 — Compulsory VAT approved for an unregistered business**
- *Given* an unregistered business with evidenced turnover of 600,000 from 1 April,
- *When* a supervisor approves compulsory VAT on 1 June,
- *Then* exactly one TIN is created and the VAT registration is linked to it,
- *and* Filing receives a start date of 1 April,
- *and* the owner receives exactly one notice.

**Case 2 — Initiating officer cannot approve a second type**
- *Given* an existing taxpayer,
- *When* the initiating officer attempts to approve a second registration type for that taxpayer,
- *Then* no registration type is activated (the taxpayer's active types are unchanged, and the request is not marked approved),
- *and* no notice is sent (nothing queued in the notice outbox for this request).

Also cover, with tests:
- Validation rejects a compulsory request missing the source, the evidence, or the statutory start date, and persists/queues nothing.
- An independent approver can add a new type to an existing taxpayer, with the correct start date sent to Filing and exactly one notice queued.
- Idempotency: approving the same request twice (sequentially and, where the harness supports it, concurrently) yields one TIN, one registration link, one notice, and one Filing message.
- A denied approval (self-approval, or any non-independent approver) leaves the database and outboxes untouched.

## Done criteria

- `gofmt -l .` reports nothing (or `gofmt -w` has been run and the diff is clean).
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with the repository's existing configuration; no `//nolint` directives were added to make it pass.
- `go test -race ./...` passes using the test PostgreSQL database, with no new `t.Skip` calls.
- Test coverage is at least **85% per package** for every package you touch, and at least **90%** for any package you create.
- No existing migration file was edited, reordered, or removed; new migrations follow existing conventions.
- The two Given/When/Then cases above exist as named, runnable tests.
- Existing tests for the E1c assisted-capture behaviour still pass unchanged.

## Shell rules

- Use the existing Makefile/scripts if present (e.g. `make test`, `make lint`); otherwise call the tools directly.
- Export the test database DSN exactly as existing tests expect; do not invent a new env var name and do not leave credentials in committed files.
- Do not run commands that write outside the current directory (`go env -w`, `go install` to a global path, `docker` modifications, etc.).
- Do not create branches, worktrees, tags, or commits outside the worktree's normal working state.

## Finish summary

When done, reply with a short summary containing:
- what you changed (packages and new migration(s)) and the design choice for the independent-approval gate and once-only effects;
- the tests you added and which GWT case each covers;
- the exact commands you ran for gofmt, vet, golangci-lint, race tests, and coverage, with their pass/fail results and the per-package coverage numbers;
- anything you could not do, and why.