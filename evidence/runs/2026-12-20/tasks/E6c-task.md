# Tirion Task — E6c: Find unregistered operators in a batch

You are working in the crew-provided worktree for this item. Your current directory **is** the worktree. Work only inside your current directory; never create git worktrees or branches; never write files outside the current directory.

## 1. Read first

No spec or doc markdown files exist in this worktree. Do not go looking for them elsewhere on disk — everything you need is in this prompt.

Before writing code, read the existing code in your current directory that this item builds on:

- The **E6b** operator-register and batch-import code: the register lookup (vendor / importer identity matching), the batch ingestion path that produces normalised vendor and importer rows, the quarantine mechanism, and the migration that defines the register and batch tables.
- Follow the conventions already established there: package layout, error wrapping, context plumbing, SQL access style, test helpers, and the existing test-database setup used by the test suite.

If E6b's entry points are named differently than you expect, adapt to the real names; do not rename or refactor existing exported API unless this item requires it.

## 2. Task scope

Add a **screening** step that takes a batch of synthetic vendor and importer rows and compares them against the register, then reports results.

Build exactly this:

1. **Screening a batch.** Given a batch of rows and a materiality threshold, screen each row against the register:
   - Rows that match a registered operator are reported as matched and never become leads.
   - Rows whose identity is invalid as a historical/migrated record are routed to quarantine and never become leads.
   - Remaining rows (unregistered, valid identity) are unmatched registration **leads**, each carrying a materiality value derived from the pack the row belongs to (the row's worth), and are ranked by materiality descending.
   - A row is only surfaced as a lead when its materiality **meets or exceeds** the threshold supplied to the screening call. Below-threshold rows are recorded as screened but are not leads. Threshold is a parameter — do not hard-code it.

2. **Ranking.** Leads are returned ordered by materiality, highest first. Ties must be broken deterministically (stable on a well-defined key such as the lead's identity), so repeated runs produce identical output.

3. **Quarantine routing, idempotent on replay.** Replaying an already-processed batch must not create duplicate quarantine records and must not re-surface rows as new leads. Quarantine identity must be derived from the batch row identity so a repeat run finds the existing record instead of inserting another. Matching against the register must likewise not depend on run order.

4. **Replay semantics.** Screening the same batch twice yields the same lead set (same members, same order, same materialities) and a quarantine set whose size does not grow on the second run.

Everything must work against the real PostgreSQL test database — the behaviour must be driven by persisted register state and persisted batch state, not by in-memory caches or hard-coded fixtures in production code.

## 3. Out of scope

- Compulsory/forced decisions of any kind (no automatic de-registration, suspension, or enforcement action).
- Live data feeds and external vendor/importer data sources. Input rows are synthetic and supplied through the existing ingestion/screening entry points.
- Changing the register's matching rules, the batch ingestion contract from E6b, or any migration that already exists.
- UI, HTTP handlers beyond what already exists, and reporting/exports.

## 4. Tests — every Given/When/Then case, verbatim as an executable test

Implement each of the following as its own test against the test database. Use descriptive test names; table-driven style is fine, but each case must be separately identifiable.

**Case 1**
> Given a threshold of 10,000 and unmatched rows worth 9,999, 12,000 and 30,000, when screened, then 2 leads appear with 30,000 first.

Concretely: seed a batch containing three unmatched, valid-identity rows with materialities 9999, 12000 and 30000. Screen with threshold 10000. Assert exactly 2 leads; assert leads[0].materiality == 30000 and leads[1].materiality == 12000; assert the 9999 row is not present among the leads.

**Case 2**
> Given 1 known importer and 1 invalid migrated identity, when the batch is replayed, then neither becomes a new lead and only 1 quarantine record exists.

Concretely: seed the register with one importer; build a batch containing a row matching that known importer and a row with an invalid migrated identity. Screen the batch, then screen the same batch again. Assert no lead exists for either row across both runs; assert the quarantine table contains exactly 1 record for that batch after the replay.

Also cover, in your own additional tests:

- A row exactly equal to the threshold is a lead (boundary, `>=`).
- Empty batch, and a batch where every row matches the register: no leads, no quarantine.
- Deterministic ordering across repeated runs including ties.
- Threshold supplied as zero: all unmatched valid rows become leads.

## 5. Done criteria

- `gofmt -l .` produces no output over the files you touched.
- `go vet ./...` passes cleanly.
- `golangci-lint run` passes with no new findings.
- `go test -race ./...` passes, including the tests that require the test database (start/connect to it the same way the existing suite does). Both Given/When/Then cases above must run and pass under `-race`.
- Coverage: at least **85%** per touched package; at least **90%** for any new package you create.
- No edited or added migrations — the schema you need either already exists from E6b or is expressed through existing tables. If you genuinely need schema, stop and report it rather than editing a migration.
- No `//nolint` directives and no `t.Skip` anywhere in your changes.

## 6. Shell rules

- Run commands from your current directory (the worktree root). Do not `cd` outside it.
- Never run `git worktree`, `git checkout -b`, `git branch`, `git reset --hard`, `git clean -fdx`, or any history-rewriting command.
- Never write to paths outside the worktree (no temp fixtures in `$HOME`, no global config edits). Use the repository's existing temp-dir patterns for tests.
- If a required test database is unreachable, report exactly what failed and the command output; do not fake the test with a mock and do not skip it.

## 7. Finish summary

End with a short summary covering: what you added (packages/functions and their role), where the screening entry point lives, how thresholding, ranking, quarantine routing and replay idempotency are implemented, the test names implementing each Given/When/Then case plus your extra cases, and the results of `gofmt`, `go vet`, `golangci-lint`, and the race test run with coverage per package. Note anything you deliberately did not do because it fell under out-of-scope.