# Task E4g: Finalise a cleared tax type independently

## Worktree rules
- Work only in your current directory.
- Never create, switch, or use git worktrees or branches.
- Never write outside the current directory.
- Run shell commands from the current directory using relative paths; do not modify the shared or production database.
- Use the repository’s existing test database configuration for database-backed tests.

## Required reading
- No spec or doc markdown files were provided for this item. Do not invent or cite any missing spec/doc path.
- Treat this task prompt and its Given/When/Then cases as the source of truth.
- Inspect the existing code, schema, and tests for the daily gates, officer submission, audit cases, VAT debits, task/outbox queueing, archiving, credential invalidation, notices, certificates, and the capabilities delivered by dependencies E4f, E4c, and E4d.

## Scope
Build on the existing E4f, E4c, and E4d implementations to finalise a cleared tax type independently, without reimplementing those dependencies.

Implement the flow for one selected tax type/account:

1. Run all three daily gates for that single tax type and determine whether they have passed.
2. Require an officer submission before final approval.
3. Require independent final approval by a different authorised officer or supervisor. The submitting officer must not be the final approver.
4. Recheck gates, blockers, and account state in the commit path before committing the finalisation. Use the repository’s transaction and locking conventions so a changed state cannot produce a partial or stale close.
5. If the recheck finds blockers, do not finalise. An open Audit case and a VAT debit must each issue their corresponding blocker task, so both tasks are issued, and the account remains pending.
6. When finalisation succeeds:
   - Close only that tax type/account, using the date the third gate passed as the closure date.
   - Archive only that account read-only for the pack retention period, while keeping its 10-year history readable.
   - Invalidate that account’s credentials.
   - Queue exactly one notice and exactly one certificate request.
   - Make the operation idempotent and safe under concurrent/duplicate approval attempts; do not create duplicate notices, certificates, tasks, or closures.
   - Do not affect other tax types or accounts, and do not cancel or change the master TIN.

Out of scope:
- Deleting or mutating retained history.
- Cancelling the master TIN.
- Changing unrelated tax types, accounts, gates, or workflows.
- Editing existing migrations.
- Adding or relying on undocumented spec/doc files.

If a schema change is genuinely required, add a new migration following existing conventions; never edit an existing migration.

## Required tests
Implement every Given/When/Then case below as an automated test, with clear assertions on persisted state and side effects:

1. **Open Audit case and VAT debit block VAT closure**
   - Given one open Audit case and a VAT debit,
   - When a supervisor attempts to close VAT,
   - Then both blocker tasks are issued and the account remains pending.
   - Assert that VAT is not closed, the account is not archived as finalised, credentials are not invalidated, and no notice or certificate is queued.

2. **Independent approval finalises cleared VAT**
   - Given all three gates passed on 18 June,
   - When a different supervisor approves,
   - Then VAT closes with 18 June as the closure date, its credentials become invalid, exactly one notice and one certificate request are issued, and its 10-year history remains readable.
   - Assert that the account is archived read-only for the retention period, only the selected account/tax type is affected, and the master TIN is unchanged.

Add supporting tests for the same-officer rejection, missing submission, failed commit-time recheck, idempotent/duplicate approval, concurrency, read-only archive behaviour, and preservation of readable history.

## Done criteria
- `gofmt` is clean on changed Go code.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes without suppressions.
- Race-enabled tests run against the test database, e.g. `go test -race ./...`, and pass.
- Coverage is at least 85% per changed package and at least 90% for any new package.
- No existing migration is edited.
- No `//nolint` directives and no `t.Skip` calls are introduced.
- All required tests are deterministic and do not rely on the current wall-clock date except through injectable/controlled time.

## Finish summary
When finished, provide a short summary covering: implemented behaviour, where it builds on E4f/E4c/E4d, tests added and results, coverage for changed/new packages, vet/lint/race status, migration changes (none or new only), and any assumptions.