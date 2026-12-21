# Task R14b — Run the registry journeys

You are working in the current directory, which is the item worktree. Do all work there.

**Hard rules on location:** work only in the current directory. Never create a git worktree or branch, never switch branches, never commit or push, and never write, move, or delete anything outside the current directory.

## Spec and documentation

This worktree contains no spec or doc markdown files. Do not invent, assume, or reference any spec or doc path. The requirements are this prompt plus the repository code and existing tests you read in the worktree. If the repository contradicts this prompt in a way you cannot resolve without guessing, stop and report the contradiction rather than inventing scope.

## Task scope

R14b joins the incremental registry scenarios produced by R14a (and earlier R1–R14 items) into the section 6 end-to-end journey suite. Build a runnable Go test suite that drives the registry through its real HTTP API against a blank PostgreSQL database.

Required behaviour:

1. **Blank database per run.** Every suite run begins from a clean, empty PostgreSQL test database and reaches the schema state only by running the repository's existing migration path. Do not seed domain state by writing SQL directly; all domain state must be created through real HTTP operations. Test-owned bootstrap that unavoidable (for example an initial operator credential) must go through the application's existing bootstrap or API path, not ad-hoc inserts.
2. **Real HTTP operations.** Journeys must exercise the real router, middleware, handlers, service layer, and database. Use a real server bound to a loopback listener and a real client; do not call service or repository functions directly to satisfy a journey assertion.
3. **Restart.** At least one journey step must tear down the running application and its connection pool and rebuild it against the same database, then assert that previously created state is still readable and that subsequent operations continue to succeed.
4. **Denials.** The suite must cover denial paths (unauthenticated request, authenticated-but-unauthorised request, and cross-owner/cross-tenant access where the model supports it). Assert both the returned status/error shape and that the denied attempt changed no state.
5. **Application-level failure recovery.** Induce a recoverable failure through a seam that already exists (dependency injection, a failing driver/wrapper, a closed pool, or similar) and assert the application returns a well-formed error, leaves no partial state, and serves correct results once the failure condition is cleared.
6. **Execution evidence and outcomes.** Every required capability R1 through R14 must be recorded as *executed* with an outcome. A required capability that is skipped, absent, or not executed is a suite failure — not a pass. The runner must be able to state, for a failing run, which capability failed and that overall success is withheld.
7. **Two independent clean runs.** Running the suite twice from blank databases must yield the same set of executed capabilities and matching outcomes. Ordering must be explicit; nothing may depend on data left over from a previous run or on map iteration order.
8. **Failure reporting.** When a journey fails, the collected results must name the failed capability and must not report overall success.

Build the runner so the two required behaviours below — missing-evidence detection and failing-journey reporting — are provable deterministically inside the test run itself, without needing a real product regression. For example, let the runner accept an injected journey list so a test can register a deliberately failing or deliberately skipped synthetic capability and assert the collected report.

## What to build on

Read the worktree before writing code: `go.mod`, the existing test packages, the existing integration/database test harness, the migration loader, the HTTP server/handler constructor, the existing R14a scenario code, and the test database environment variable conventions. Reuse the existing harness, server bootstrap, and migration runner rather than creating a parallel one. Match the naming, table-driven style, and assertion helpers already used in the repository. If a harness piece needs a small, additive extension to support restart, clean-database reset, or result reporting, make that extension locally and keep it minimal.

## Out of scope

- Live third-party integrations, real external endpoints, and any network-dependent service.
- The stretch goals.
- New product features or behaviour changes to production code.
- Schema changes or migration edits.
- Rewriting or weakening existing R1–R14 scenarios; they are inputs to this suite.

## Tests

Write a test for each of the following. Name them clearly in the repository's existing style.

**Case 1 — two independent clean runs.**
*Given* two independent clean runs, each starting from a blank database, *when* the journey suite finishes, *then* each required capability R1 through R14 has recorded execution evidence and the outcomes of the two runs match; and a required capability that is skipped or never executed causes the suite to fail.

Implement this as a test that runs the suite twice against separately created blank databases, asserts the recorded capability sets are identical and complete, asserts no required capability is marked skipped, and asserts outcomes match. Include a negative assertion path: a synthetic required capability that is skipped or unexecuted makes the collected result a failure.

**Case 2 — deliberately failing journey.**
*Given* a deliberately failing journey included in a test run, *when* the results are collected, *then* the failed capability is named in the report and overall success is withheld.

Implement this as a test that registers a synthetic failing capability through the runner's injection seam, collects results, and asserts the report names that capability and that the run does not report success.

In addition, cover with focused tests: blank-database reset actually empties the schema, restart tears down and rebuilds the application and preserves state, denial assertions do not mutate state, recovery leaves no partial state, and the report formatter handles an empty capability set as a failure. If the real R1–R14 journeys are cheap enough to run, run them; otherwise ensure every capability's presence is still asserted against the real registered journey list so the suite cannot silently lose one.

## Done criteria

- `gofmt -l` reports no files; format only the files you changed.
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository's configuration.
- `go test -race ./...` passes with the test database environment configured, including this suite.
- Coverage is at least 85% per package you touched and at least 90% for any new package you introduce (measure with `go test -cover`).
- No migrations are added, edited, or reordered.
- No `//nolint`, no `t.Skip`, no build-tag or environment-based skipping of required cases. If the test database is unavailable, the suite must fail loudly rather than skip.
- No changes to production behaviour. If a small production change is genuinely required for a test seam, keep it additive, justify it in the finish summary, and do not alter existing semantics.
- No new external dependencies unless strictly necessary; prefer the standard library and dependencies already in `go.mod`.

## Shell rules

- Run every command from the current directory. Do not `cd` outside it.
- Do not create git worktrees or branches; do not commit, push, or run any history-rewriting command.
- Do not write files outside the current directory.
- Guard test-database operations: only drop or recreate databases whose name the test configuration created for this run; never run destructive SQL against a database that the harness did not create.
- Put explicit timeouts on long commands such as the race test run, and capture output so failures can be diagnosed.
- If a command fails, fix the cause and rerun it before reporting done. Do not report done with a failing command.
- Do not attempt to fetch live external services.

## Finish summary

End with a short report covering: the files you added or changed; any new package and its purpose; how the journey suite is invoked and which environment it needs; how the two Given/When/Then cases are implemented and proven; the exact commands you ran and their results (gofmt, vet, lint, race tests, coverage figures per package); any production or harness change you made and why; and confirmation that no migration was edited, no `nolint` or `t.Skip` was added, and no worktree or branch was created.