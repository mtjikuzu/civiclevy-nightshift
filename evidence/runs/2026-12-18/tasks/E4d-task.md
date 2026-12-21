# Task: E4d — Finalise closure and preserve the archive

## Workspace and shell rules

- Work only in your current directory (the item worktree). Do not create git worktrees or branches. Do not write files outside the current directory.
- Run shell commands from the repository root in the current directory.
- Use the repository's configured test PostgreSQL database for integration and race tests. Never point destructive database commands at a non-test database.
- Do not edit existing migration files. If schema changes are required, add a new forward migration following the repository's existing convention.
- Do not add `//nolint` directives and do not use `t.Skip`.

## Spec and documentation to read

No spec or doc markdown files were found in the worktree. Do not invent or reference missing spec/doc paths. Use this task description and the Given/When/Then cases below as the source of truth, and inspect the existing E4c closure implementation, migrations, and tests in the current directory to match established conventions.

## Task scope

Extend the E4c closure workflow so that terminal closure requires:

1. Officer submission of the closure case.
2. Independent approval by a different officer, validated against the current clearance state.
3. On approval, a terminal deregistration transition that:
   - sets the effective date (the approval/closure effective date, e.g. 18 June),
   - keeps the TIN reserved,
   - records immediate credential invalidation from the effective date,
   - queues exactly one formal notice,
   - queues the deregistration certificate,
   - appends terminal history with the effective date and retention metadata,
   - makes the terminal record read-only for its retention period.

A pending case remains locked when approval is attempted by the submitting officer, even when all gates have passed. No notice, invalidation, certificate, or terminal transition may occur in that case.

The archive must preserve terminal history and read-only retention for the configured retention period (10 years in the acceptance case). An auditor lookup after 9 years must still return the terminal record with status `Deregistered`, the effective date, and the full read-only history.

## What to build on

- Build on the E4c pending closure case, gate evaluation/submission, clearance model, credential store, notification queue, and terminal history structures already present in the repository.
- Reuse the existing officer identity and authorization mechanisms rather than creating a parallel approval system.
- Reuse the existing clock/time injection pattern if one exists so tests can run deterministically at 18 June and at effective date + 9 years.
- Reuse existing repository/transaction patterns so the terminal transition, credential invalidation, notice enqueue, certificate enqueue, and history append are atomic and race-safe.
- Make approval idempotent or otherwise reject repeat terminalisation so exactly one notice and one deregistration certificate are queued.

## Out of scope

- Physical deletion or purging of terminal records.
- Reopening terminal TINs or reversing deregistration.
- Changes to unrelated closure gates or clearance rules beyond validation against current clearance.
- Modifying existing migration files.

## Required tests

Implement each Given/When/Then case as an automated test. Use the real test database for persistence paths where appropriate and the injected/fixed clock for dates.

1. **Submitting officer cannot self-approve**
   - Given a pending closure case with 3 passed gates,
   - when the submitting officer attempts to approve it,
   - then the case remains locked/pending, no terminal transition occurs, and no notice is sent.
   - Also assert that no credential invalidation or deregistration certificate is produced.

2. **Independent approval finalises closure**
   - Given an independent officer approves closure with effective date 18 June,
   - when the taxpayer closure is finalised,
   - then the TIN remains reserved,
   - all credentials for the TIN are invalid from 18 June,
   - exactly 1 formal notice is queued,
   - the deregistration certificate is queued,
   - terminal history records `Deregistered` with effective date 18 June.

3. **Read-only retention and auditor lookup**
   - Given a 10-year retention period,
   - when an auditor looks up the TIN after 9 years,
   - then the record shows `Deregistered`, the effective date, and the full read-only terminal history.
   - Assert the record remains read-only and is not physically deleted.

Add focused tests for approval against stale/expired clearance being rejected, repeat approval not duplicating notices/certificates, and concurrent approval attempts preserving the single-terminal-transition invariant.

## Done criteria

- `gofmt` produces no changes.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with no new suppressions or `nolint` directives.
- Race tests pass with the test database, e.g. `go test -race ./...` using the repository's test-database configuration.
- Package coverage is at least 85% per package, and at least 90% for any new package introduced by this item.
- No existing migration files are modified; any new schema change is in a new forward migration.
- No `t.Skip` or `//nolint` is introduced.
- All Given/When/Then cases above have passing automated tests.

## Finish summary

Finish with a short summary covering: what changed, whether a new migration was added, the exact test/lint/coverage commands run and their results, and any residual risk or follow-up.