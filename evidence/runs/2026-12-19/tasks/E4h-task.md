Work only in your current directory. This worktree is already prepared; do not create git worktrees or branches, and do not write outside the current directory.

## Spec and docs to read first

No spec or doc markdown files are present in the worktree. Do not rely on or name any. Use this prompt and the existing E4f implementation and tests in the repository as the source of truth. Inspect the existing Go packages involved in final returns, clearance opening, filing snapshots, and period generation before editing.

## Task scope

Build on the existing E4f behavior and correct the final return deadline and intervening-period handling:

- Base the due date for the final return and for every missing intervening return request on the case opening day plus the configured pack calendar interval.
- Clip the final return’s coverage at cessation. Do not request periods after cessation, and cancel or suppress future returns beyond the final period.
- Compare the Filing snapshot against the periods through cessation. Request every missing intervening return once, never duplicate an existing return, and include outstanding obligations on suspended types in that comparison.
- Preserve existing interfaces and patterns where possible. Do not calculate liabilities.

## Out of scope

- Liability calculation.
- Unrelated return types or workflows.
- Schema or migration changes; do not edit existing migrations.
- Reworking unrelated clearance or filing-snapshot behavior.

## Required tests

Add tests for every Given/When/Then case, using the existing test structure and test database where persistence is involved. Each case must be independently identifiable in test output:

1. Given monthly VAT ending 18 June and a case opened 20 June, when the interval is 10 days, then June covers 1 to 18 June, is due 30 June, and July onward is cancelled.
2. Given a missing May return and an existing final June return, when clearance opens on 18 June, then only May needs generation/requesting, once, with a deadline of 28 June; June is not regenerated.

Also cover that outstanding obligations on suspended types are included when determining missing intervening periods.

## Done criteria

- `gofmt` reports no changes on changed Go files.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes.
- `go test -race ./...` passes with the repository’s test database configured; database-backed tests must execute and must not be skipped.
- Test coverage is at least 85% per package and at least 90% for any new package.
- No edited or new migrations.
- No `nolint` directives and no `t.Skip`.
- No worktrees or branches created, and no files written outside the current directory.
- The final diff contains only changes needed for this item.

## Shell rules

Run all commands from the current directory. Do not `cd` outside it, install tools, use the network, alter git configuration, create worktrees or branches, or modify database schema/migrations. Use the existing Go toolchain and test-database environment. If temporary files are needed, create them under the current directory and clean them up.

## Finish summary

Return a short summary listing what changed, the tests added, the commands run with their results, and the coverage reported for each affected package.