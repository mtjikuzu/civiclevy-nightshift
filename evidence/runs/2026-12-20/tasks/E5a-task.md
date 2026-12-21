# Tirion task: E5a — Open a verified transfer case

## Working rules (read first)

- Work only in your current directory. It is already the item worktree.
- Never create git worktrees or branches. Do not run any worktree or branch command.
- Never write outside the current directory.
- Use bash for shell commands and run them from the current directory. Do not `cd` outside it.
- Do not install tools; use the repository's existing Go toolchain, `golangci-lint`, and PostgreSQL test database configuration.
- If a command fails, diagnose and fix the cause. Do not silence it with `nolint`, `t.Skip`, build tags, or by weakening the tests.

## Spec and doc files to read

- No spec or doc markdown files are present in the worktree, so there are no spec sections to read.
- Do not create, invent, or edit spec or doc files.
- Treat this prompt, the existing code, and the existing migrations in the current directory as the source of truth.

## Task scope

Implement E5a: open a verified transfer case.

1. **Verify the relocation.**
   - Verify the move against the pack district.
   - Verify the move against a simulated company record.
   - An address that fails either verification must not open a case and must leave the taxpayer unlocked (no reservation left behind).

2. **Accept officer segment changes.**
   - A segment change applied by an officer is accepted and recorded on the resulting case/transfer where relevant.

3. **Consume automatic promotion requests.**
   - Consume automatic promotion requests for the strategic sector.
   - Duplicate deliveries of the same promotion request must be idempotent: exactly one case opens.
   - For a large-taxpayer promotion, the case opens with the configured large-taxpayer office and the configured segment.

4. **Reserve the taxpayer.**
   - Reserve (lock) the taxpayer when a verified case opens.
   - Release the reservation if verification fails or case creation does not complete.

5. **Route the proposed destination to the current office for review.**
   - The case is opened in the taxpayer's current home office (office A), with the proposed destination office (office B) attached for review.
   - The taxpayer's home office must remain office A. Do not change it.

6. **Outside scope.**
   - Do not change the home office.
   - Do not approve or execute the transfer.
   - Do not build the review approval workflow or the post-approval relocation.

## What to build on

- Dependency E2g's delivered pieces and the existing code for taxpayers, offices, districts/packs, segments, promotions, transfers/cases, and taxpayer reservation/locking.
- Existing configuration and lookup mechanisms used to resolve offices, districts, segments, and the configured large-taxpayer office/segment.
- Existing migration conventions. Do not edit existing migration files.
- Existing test helpers and test database setup. Use the real PostgreSQL test database; do not substitute an in-memory store.

If the repository already has a transfer/case entity or a reservation/locking primitive, extend it rather than creating a parallel one. Keep the new code within the repository's existing package layout and conventions.

## Required tests

Add each Given/When/Then case as an executable test. Use the repository's test framework and the configured test database.

1. **Verified move from A to B**
   - Given a taxpayer whose home office is office A, moving to a destination in HOME South.
   - When the district check passes.
   - Then office A receives a pending transfer case whose proposed destination is office B, and the taxpayer's home office remains office A.

2. **Duplicate strategic sector promotion delivery**
   - Given two deliveries of the same strategic sector promotion request.
   - When both are processed.
   - Then exactly one case opens, and it opens with the configured large-taxpayer office and the configured segment.

3. **Unverified address**
   - Given an unverified address.
   - When a move is requested.
   - Then no case opens and the taxpayer remains unlocked.

Also add tests covering the remaining requirements where they are not already covered by the cases above:

- Simulated company record verification passes and fails.
- A failed verification leaves no reservation behind.
- A successful verified move reserves the taxpayer.
- An officer segment change is accepted and recorded.
- A large-taxpayer promotion uses the configured office and segment rather than the current home office.
- The case is routed to the current office for review and never changes the home office.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with the repository configuration.
- `go test -race ./...` passes against the test PostgreSQL database.
- Coverage is at least 85% for every touched existing package and at least 90% for any new package (check the repository's coverage command and report the numbers).
- No existing migration file is edited. Add a new migration only if a schema change is genuinely required.
- No new `//nolint` directives and no `t.Skip`.
- The new behavior is covered by the Given/When/Then tests above.

## Finish summary

Reply with a short summary containing:

- The behavior implemented and any schema/configuration changes.
- The new or changed tests.
- The results of gofmt, go vet, golangci-lint, race tests, and coverage per package.