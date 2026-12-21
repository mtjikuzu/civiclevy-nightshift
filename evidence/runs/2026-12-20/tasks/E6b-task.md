# Task: E6b — Quarantine unverified migrated records

## Working directory and shell rules

- Work only in your current directory (the item worktree). Never create git worktrees or branches, and never write outside the current directory.
- No spec or doc markdown files were found in the worktree. Use the roadmap description and Given/When/Then cases in this prompt as the requirements, and inspect the existing Go packages and tests to match the repository's conventions.
- Run all commands from the current directory. Do not edit existing migration files. Do not add `//nolint` directives or `t.Skip` calls.

## Read first

There are no spec or doc files to read. Before writing code, explore the existing packages that implement:

- the E2a migration screening / import pipeline,
- draft capture and resumption by reference,
- identity evidence and duplicate (TIN) checks,
- the active register and its counts.

Match the existing naming, error handling, transaction patterns, and test helpers. Do not redefine those behaviours; reuse them.

## Task scope

Implement quarantine for incomplete migrated records so they stay dormant and unverified, outside the active register:

1. **Screening and quarantine.** When migrated records are screened, any record missing required identity evidence is quarantined rather than admitted. Quarantined records are marked unverified, remain dormant, and are excluded from the active register count. Records with complete evidence continue to be admitted as before.
2. **Draft capture and resume by reference.** Quarantined records can be corrected using the existing draft capture mechanism, storing a partial correction against a draft reference. Another authorised session can resume the same draft reference and sees the same reference and changes, without creating a second TIN.
3. **Release gate.** Releasing a quarantined record back into the active register requires the usual identity evidence and duplicate checks to pass first; a record failing either check remains quarantined.

Keep changes minimal and consistent with E2a's structures. Add migrations only if strictly necessary and only as new files — never modify existing migrations.

## What to build on

- Reuse the existing draft capture/update flow and its reference identity; do not build a parallel draft store.
- Reuse existing identity evidence validation and duplicate/TIN checks for release.
- Extend existing screening to classify records as admitted or quarantined, and ensure active-register counts naturally exclude quarantined records.

## Out of scope

- Bulk file parsing or new import formats.
- Any path that bypasses approval or the standard identity/duplicate checks during release.
- Changes to unrelated register or identity features.

## Tests

Write automated tests covering every case below, using the existing test-database helpers:

- **Given 10 migrated records including 2 missing required identity evidence, when screened, then those 2 remain unverified and contribute zero to the active count.**
  - Assert both records are quarantined and marked unverified, and that the active register count reflects only the 8 complete records.
- **Given a quarantined record with a partial correction, when another authorised session resumes it, then the same draft reference and changes remain and no second TIN exists.**
  - Assert the resumed session observes the same draft reference and the same partial corrections, and that the TIN/duplicate state shows exactly one record, not two.

Also test that a quarantined record with complete corrected evidence and no duplicate passes the standard checks and can be released, and that a record failing identity evidence or duplicate checks on release remains quarantined.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with no new `//nolint` directives.
- `go test -race ./...` passes using the test database (verify how existing tests locate it and use the same setup).
- Coverage at least 85% per changed package, and at least 90% for any new package.
- No edited migration files; any new migration is a new file only.
- No `t.Skip` calls added.

## Finish summary

End with a short summary: the packages changed, the new migration(s) if any, how quarantine and release reuse draft capture and checks, and the command results for gofmt, vet, lint, race tests, and coverage.