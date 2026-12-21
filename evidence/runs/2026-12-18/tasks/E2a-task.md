# Tirion Task — E2a: Reserve one open maintenance request

## Context

You are working in the worktree the crew already prepared. Your current directory **is** the worktree root. Work only inside it.

No spec or doc markdown files were provided for this item, so this prompt plus the existing code from dependency **E1a** is the full source of truth. Do not go looking for spec files elsewhere on the machine.

Read first, in the current directory:

1. The package that implements the amendment / maintenance-request lifecycle delivered by **E1a** — its domain types, service methods, repository/SQL layer, HTTP handlers, error mapping, and the tests already written for it.
2. The migration set to see how the maintenance request table, its statuses, and the taxpayer revision counter are modelled today (read migrations; never edit them).
3. The shared HTTP error/envelope helpers to see how a conflict response is currently built and serialised.
4. The integration-test harness that provisions the test database, so your new tests use the same entrypoint and the same DSN handling as existing ones.

If anything in the description below contradicts what E1a already established (naming, status values, route shapes, error codes), the existing code wins for naming and you follow the description for behaviour. State any such deviation in your finish summary.

## Task scope

Implement **reservation of the taxpayer when an approval-gated amendment is submitted**:

- A taxpayer may hold **at most one open maintenance request** at a time. "Open" means the request has been submitted and is awaiting a decision, per the status vocabulary E1a already defines.
- **Drafts are not reservations and must not be restricted.** Multiple drafts for the same taxpayer against the same revision may coexist freely. Only *submission* acquires the reservation.
- **Submission checks the base revision.** A draft carries the revision it was authored against. On submit, the base revision must still equal the taxpayer's current revision; a stale base revision must be rejected with the existing conflict semantics rather than being silently rebased or applied.
- **Contention must be safe under real concurrency.** The reservation must be enforced by a database-level uniqueness guarantee (for example a partial unique index over the open state, or an equivalent reservation row with a unique key). Application-level "check then insert" is not acceptable as the sole guard. Concurrent submissions that both pass validation must not both succeed.
- **The losing request must surface as HTTP 409 referencing the open request**: a machine-readable error code plus the identifier of the request that holds the reservation, carried in the same error envelope shape the codebase already uses for conflicts.
- **Authorisation precedes contention.** An unauthorised caller submitting against an open request still receives the existing authorisation failure (403 / 404 per existing conventions); it must never receive a 409 that leaks the existence or identity of another user's open request.
- **Release in the closing transaction.** When an open request is approved, rejected, or withdrawn, the reservation must be released inside the *same* transaction that transitions the request out of the open state. No out-of-band cleanup, no scheduled sweeper, no second transaction. If the close transaction rolls back, the reservation must remain held.
- After a release, a new submission against the **current** revision must succeed immediately — no retry loop, no delay.

Where a schema change is required, add a **new** migration file following the numbering and file-naming convention already present in the migrations directory. Existing migrations must not be modified in any way.

## What to build on

- The E1a maintenance-request domain type, its status constants, and its submit / approve / reject / withdraw service methods.
- The existing revision counter and any optimistic-concurrency handling already present for the taxpayer aggregate; reuse its conflict error rather than inventing a parallel one.
- The existing repository/SQL layer, transaction helper (use the same `BeginTx`-style helper and isolation choices the rest of the codebase uses), and the error-mapping layer that turns storage errors into HTTP responses.
- The existing test database harness and the fixture helpers already used by E1a tests.
- If a database error must be translated into the domain conflict error, translate the specific unique-violation case the reservation guard raises — do not blanket-map all constraint violations.

## Out of scope

- Locking or restricting drafts (competing drafts must stay allowed).
- Preventing unrelated taxpayers from applying, holding, or submitting request types that do not belong to the reserving taxpayer.
- Any change to approval routing, authorisation policy, notification, or audit semantics beyond what closing a request already does.
- Front-end or client changes.
- Editing existing migrations, or any data backfill beyond what your new migration strictly needs.

## Tests — every case below must exist as an executable test

Write these as real tests in the package you change. The concurrency case must exercise a real database through the integration harness, not mocks.

**Case 1 — concurrent submission, one winner**

- *Given* two drafts for the same taxpayer, both authored against revision 4, and no open request,
- *When* both drafts submit concurrently,
- *Then* exactly one submission succeeds and the other is rejected with HTTP **409**, and the rejected response body references the open request (its identifier) that the succeeding submission created.

Additional assertions for this case:

- Exactly one open request exists in the database afterwards.
- The failing submission did not partially persist (no orphan reservation, no half-written request row).
- Repeat the concurrent scenario enough times (or drive it deterministically from two goroutines released by a barrier) that a passing run is not luck; the test must be stable under `-race`.

**Case 2 — release on close**

- *Given* an open maintenance request for a taxpayer,
- *When* it is approved, rejected, or withdrawn (cover all three as separate subtests or separate tests),
- *Then* a new request against the current revision can submit immediately and succeeds.

Additional assertions for this case:

- The close and the release happen in one transaction: assert that a forced rollback of the close leaves the request open *and* the reservation held.
- Submitting a second request while the original is still open (before the close) fails with 409 referencing the still-open request — proving the release, not the passage of time, is what unblocks the next submission.

**Case 3 — base revision check**

- *Given* a draft authored against revision 4,
- *When* the taxpayer's current revision has advanced and the draft submits,
- *Then* the submission is rejected with the existing conflict response and the draft remains a draft (no reservation taken).

**Case 4 — competing drafts are allowed**

- *Given* one taxpayer,
- *When* several drafts are created against the same revision,
- *Then* creation succeeds for all of them and no reservation exists until one of them submits.

**Case 5 — authorisation before contention**

- *Given* an open request owned by taxpayer A,
- *When* an unauthorised caller attempts to submit,
- *Then* the call fails with the pre-existing authorisation response and the response body does not disclose taxpayer A's open request identifier.

## Done criteria

- `gofmt -l` reports no files (or run `gofmt -w` on everything you touched).
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with **no** new `//nolint` directives and no config relaxations.
- `go test -race ./...` passes; integration tests run against the provided test database using the existing harness environment variables. Do not skip them — `t.Skip` is not permitted, and no build tag may exclude the new tests from the default run.
- Coverage: **≥ 85% per package** you touched, and **≥ 90%** for any package that is new. Measure with `-cover` and report the numbers in your summary.
- Existing migrations are byte-identical to before your change; your schema change is a new migration.
- The concurrency test proves the invariant at the database level: temporarily removing your uniqueness guarantee should make it fail (verify by reasoning or a quick local experiment, then restore).
- No dead code, no unused exported identifiers, no TODOs left behind.

## Shell rules

- Run every command from the current directory (the worktree root). Never `cd` out of it.
- Do **not** create git worktrees, branches, tags, or stashes. Do not run `git checkout` on other branches. Commit nothing unless the harness explicitly tells you to.
- Do not write, create, or modify any file outside the current directory (no temp files in `/tmp` for persisted artefacts, no edits to shared config, no touching other checkouts).
- Do not modify files under the migrations directory other than adding your new migration file.
- Do not install global tooling; use what the repository already provides.
- If a command would mutate state outside the worktree (global caches, shared databases beyond the designated test database), stop and report instead of running it.

## Finish summary

End with a short written summary covering:

1. The schema change (new migration name and what it enforces) and the mechanism that releases the reservation.
2. How the 409 conflict is produced and mapped, including the error code and the field carrying the open request identifier, and how unauthorised callers are kept from seeing it.
3. Where the base-revision check lives and which error it reuses.
4. The tests added, mapped one-to-one to the Given/When/Then cases and sub-assertions above.
5. Exact results of `gofmt`, `go vet`, `golangci-lint`, `go test -race ./...`, and per-package coverage figures.
6. Any place where the existing E1a code forced a naming or shape deviation from this prompt, and why.