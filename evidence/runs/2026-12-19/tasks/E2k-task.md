# Tirion Task — E2k: Record effective profile intervals

You are working in the repository worktree that is already your current directory. Work **only** in your current directory. Do **not** create git worktrees or branches, do not switch branches, and never write, create, or modify files outside the current directory. Everything you need is already checked out here.

## 1. Read first

No spec or doc markdown files exist in this worktree; the authoritative requirements are in this task prompt and in the existing code. Before writing code, read:

- The item description and Given/When/Then cases in section 2 below.
- The existing profile domain code, profile repository, migrations directory, and existing profile/revision tests produced by dependencies **E2i** (approved profile revisions) and **E2b** (protected-field audit logging), so you extend the established patterns instead of inventing parallel ones.
- The repository's lint/test conventions visible in build files and existing tests, including how tests obtain the test PostgreSQL database.

If something is genuinely ambiguous, choose the smallest interpretation consistent with the existing code and record the choice in your finish summary rather than asking.

## 2. Scope

Index approved profile revisions and their protected field changes by **effective date** and **recording time**.

- Every profile attribute is in scope: legal name, address, bank details, year end, and all other profile attributes already modelled by the profile aggregate.
- An approved profile revision produces effective-dated knowledge: for a given `effective_date`, the revision effective on that date supplies the profile's field values.
- Each recorded change carries a **recording time** (`recorded_at`-style timestamp, distinct from the effective date), and reconstruction must support a **recording cutoff**: only knowledge recorded at or before the cutoff is visible.
- Corrections append new facts. A correction effective on an earlier or equal date than a previously recorded fact supersedes it for effective-date lookups, but the earlier recorded row is never rewritten or deleted.
- Protected field changes (at minimum legal name, address, bank details — plus any other attribute the existing code classifies as protected) are captured as change records indexed by effective date and recording time, without storing protected values in audit log output.

### Build on

- The E2i revision/approval model and its persistence: reuse the revision identifiers, profile identifiers, and approval path rather than creating a second approval flow.
- The E2b audit logging path: hook the interval/change indexing into the existing approval/recording entry point so a change is recorded exactly once per approved revision.
- Existing migration numbering and style, and the existing test database harness.

## 3. Out of scope

- Deleting, compacting, or rewriting superseded facts (no pruning, no "latest only" tables that overwrite history).
- Exposing protected values in audit logs or any log output, error strings, or change summaries.
- Any change to approval workflow semantics beyond emitting the new interval/change records.

## 4. Given/When/Then cases (must all exist as automated tests)

Write an executable test for each case, using the real test PostgreSQL database (no mocks of the persistence layer for these cases).

1. **Effective-date reconstruction across multiple changes**
   Given a profile with 2 name changes and 2 address changes spread over 5 years,
   When the profile is reconstructed as of `2024-06-30`,
   Then the single version effective on that date supplies both the name and the address, and no field is mixed from a non-effective version.

2. **Recording cutoff hides a later-recorded correction**
   Given a year end correction with effective date `2024-06-30` that is recorded after an earlier year end value,
   When the profile is reconstructed with a recording cutoff that precedes that correction's recording time,
   Then the earlier year end remains the visible value, even though the correction's effective date is on or before `2024-06-30`.

3. **Boundary on the effective date**
   Given a change effective exactly on `2024-06-30`,
   When reconstructed as of `2024-06-30`,
   Then that change is included; when reconstructed as of `2024-06-29`, the prior value is returned.

4. **Boundary on the recording cutoff**
   Given a change recorded at timestamp T,
   When reconstructed with cutoff exactly T, it is visible; when the cutoff is strictly before T, it is not.

5. **Append-only corrections**
   Given an approved correction,
   When it is recorded,
   Then the previously recorded rows are unchanged (same values, same recording times) and the correction exists as an additional row; a reconstruction with the earlier recording cutoff still returns the pre-correction knowledge.

6. **All attributes covered**
   Given an approved revision that changes legal name, address, bank details, year end, and at least one other profile attribute,
   When intervals and change records are indexed,
   Then every changed attribute is retrievable by effective date and recording time, and the audit log entry contains the field identifiers and change metadata but not the protected values.

7. **Idempotent recording**
   Given an approved revision that is processed twice through the recording path,
   When recorded a second time,
   Then no duplicate interval or change rows are created and the reconstruction result is unchanged.

## 5. Done criteria

All of the following must hold before you finish:

- `gofmt -l .` reports no files (run gofmt on all Go files you touched).
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with the repository's existing configuration; do **not** add `//nolint` directives or anything equivalent.
- `go test -race ./...` passes with the test PostgreSQL database available and configured via the repository's existing test-database environment variables/setup.
- Every Given/When/Then case above is covered by a test that actually exercises the database.
- Coverage: at least **85%** per package you touch, and at least **90%** for any package you create.
- Migrations: only **new** migration files are added. Existing migration files are not edited, renamed, reordered, or deleted. New migrations are forward-only and consistent with the project's migration runner.
- No `t.Skip` (including conditional skips used to hide missing DB setup) for the new tests.
- No protected values (bank details, addresses, legal names) appear in log output, audit log payloads, error messages, or test fixtures that assert on logs.

## 6. Shell rules

- Run all commands from your current directory (the repository root of the worktree); do not `cd` outside it.
- Never run `git worktree`, never create or switch branches, and never `git commit`/`git push` unless explicitly asked.
- Never modify files outside the current directory; no writes to `$HOME`, `/tmp` outside the repo's own temp dirs, or shared paths.
- Use non-interactive commands only; avoid editors, pagers, and prompts.
- Prefer targeted commands while iterating, then run the full done-criteria suite once at the end.

## 7. Finish summary

End your work with a short summary (a handful of lines) covering: what you added (migrations, packages, entry points), how each of the 7 test cases is covered, the chosen interpretation of any ambiguity (e.g. timestamp precision, tie-breaking between two changes with equal effective date, how "the effective version" is selected), and the exact commands and results for gofmt, vet, golangci-lint, race tests, and coverage.