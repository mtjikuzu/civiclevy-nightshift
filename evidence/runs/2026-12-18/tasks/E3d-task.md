# Tirion Task — E3d: Reinstate a verified tax type

## Working rules (read first)

- Work only in your current directory. That directory is already the item worktree.
- Never create git worktrees, never create or switch branches, never clone, and never write, `cd`, or generate files outside your current directory.
- Do not edit, reformat, or add migrations that already exist in the repository. If a schema change is genuinely required, add it as a new migration only if the repository's convention already supports it; prefer implementing the change without schema edits.
- Do not add `//nolint` directives, and do not use `t.Skip`, `t.Skipf`, or build tags to hide failing tests.
- Everything you need is in this prompt: no spec or doc markdown files exist in the worktree, so derive the requirements from this item description and from the existing code for the reactivation decision and its tests.

## Spec / docs to read

- There are no spec or doc files in this worktree. Do not reference or invent document paths.
- Instead, before writing code, read the existing reactivation-decision implementation and its tests (the work landed for E3b), the tax-registration state and status model, the evidence/verification records for parent, eligibility, address and bank details, and the transactional outbox used for filing and certificate events. Understand how the decision currently evaluates requests, how it rejects them, and how it writes outbox rows, so E3d extends that path rather than adding a parallel one.

## Task scope

Owners and officers can request reinstatement of a suspended tax type. Handle those requests through the existing reactivation decision, extending it so that it:

1. Re-verifies the decision's prerequisites at decision time: the parent registration is active, the tax type is eligible for reactivation, the address evidence is current, and the bank evidence is current. Stale or missing evidence blocks approval.
2. On rejection, leaves the tax type `Suspended` and writes no outbox resumption event (and no certificate request).
3. On approval, records the effective date of reinstatement and transitions the tax type to `Active` with that effective date.
4. In the same transaction as the transition, queues two outbox entries together: one filing-resumption event and one certificate-replacement request, both carrying the effective date.
5. Is idempotent for a replayed approval: replaying the same decision/request for a tax type that is already `Active` with that effective date must not create duplicate outbox rows, must not change the recorded effective date, and must return the same outcome.

Out of scope: reopening or amending previously filed periods, and issuing or delivering credentials/certificates themselves (only the certificate-replacement request is queued).

## What to build on

- The existing reactivation decision from E3b: reuse its request type, decision result, authorization path for owner and officer actors, and rejection/approval flow. Add the reinstatement checks and effects into that flow.
- Existing evidence freshness and verification logic for parent, eligibility, address and bank. Reuse it rather than reimplementing staleness comparisons.
- The existing transactional outbox and its event types for filing resumption and certificate replacement. Add whatever event payload fields are needed for the effective date.
- Existing idempotency/concurrency handling in the decision path (unique constraints, advisory/row locks, or request keys). Approval plus outbox writes must be atomic and safe under concurrent duplicate approval attempts.

## Required tests — every Given/When/Then case as a test

Implement each case as a runnable test (DB-backed where persistence is involved, running against the test database configured in the environment):

- **Case 1** — Given VAT is `Suspended` and its bank evidence is stale, when approval is attempted, then VAT remains `Suspended`, the effective date is not recorded as reinstated, and no filing-resumption event (and no certificate request) is written to the outbox.
- **Case 2** — Given current parent, eligibility, address and bank evidence and an active parent, when an independent approval takes effect on 1 July and the approval is replayed, then VAT is `Active` with effective date 1 July, and the outbox holds exactly one resumption event dated 1 July and exactly one certificate-replacement request, with no duplicates from the replay.

Add focused tests for the supporting rules, at minimum:

- Rejection when the parent is not active (including suspended/closed parent) leaves the tax type `Suspended` with no outbox rows.
- Rejection when the tax type is not eligible for reactivation.
- Rejection when address evidence is stale, and when bank evidence is missing or stale.
- Approval writes the resumption event and certificate-replacement request in the same transaction as the status change: if the outbox write fails, the status remains `Suspended`.
- Replay after a successful approval returns the same outcome and writes no additional outbox rows; concurrent duplicate approvals produce exactly one resumption and one certificate request.
- Owner-initiated and officer-initiated requests both go through the same decision and produce identical effects.

## Done criteria

- `gofmt -l` reports no unformatted files.
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository configuration and no new suppressions.
- `go test -race ./...` passes, including DB-backed tests against the configured test database. Tests that need PostgreSQL must fail loudly if the test database is unreachable rather than skip.
- Coverage is at least 85% per package for touched packages and at least 90% for any new package.
- No existing migration files are edited or deleted.
- No `//nolint` directives and no `t.Skip`/`t.Skipf` are added.

## Shell rules

- Run all commands from your current directory; do not `cd` outside it and do not write build artifacts, coverage files, or logs outside it (clean up temporary files before finishing).
- Do not run any command that creates, moves, or deletes git worktrees or branches; do not `git push` or rewrite history.
- Never modify or drop the test database in ways that break other suites; scope any test data setup to the tests that need it and clean it up.
- Do not touch migration files that already exist.

## Finish summary

End with a short summary: what you changed in the reactivation decision, how each of the two Given/When/Then cases is covered by tests, the exact verification commands you ran and their results (gofmt, vet, lint, race tests, coverage per package), and any residual risk or follow-up (for example, anything deferred to filing resumption or certificate issuance).