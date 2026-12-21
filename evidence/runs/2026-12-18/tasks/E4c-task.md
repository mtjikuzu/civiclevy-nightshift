Task: E4c — Recheck deregistration clearance daily

Repository rules
- Work only in your current directory. Never create git worktrees or branches, and never write outside the current worktree.
- Do not create spec or doc markdown files. The worktree contains no spec/doc markdown files; use this prompt and the existing code as the specification.
- Do not edit existing migrations.

Spec and docs to read
- No spec or doc markdown files are present in the worktree.
- Inspect the existing implementation for the E4b clearance job/workflow and the E3b suspension checks before changing anything.

Task scope
- Implement the daily recheck for deregistration clearance.
- Reuse the existing suspension checks for: open audit, objection, or enforcement cases; unfiled or unposted final returns; outstanding balances.
- Evaluate each gate independently, record each gate result and reason, and route each failure separately to the responsible team/task queue.
- Keep closure blocked while any gate fails. Recheck on each daily run until all gates pass under pack policy.
- Make the recheck idempotent: rerunning the job must not duplicate open tasks, refund requests, statements, or payment notices.
- Balance handling:
  - A debit above the pack-policy tolerance must route to Collections, send the owner a statement and payment notice, and block closure.
  - A credit must use the existing Accounting refund request/confirmation path. Once Accounting confirms the requested refund, the balance gate passes and later daily runs must not create a second refund task.
- Return handling: a filed but unposted final return must route a task to the return officer and keep closure waiting for posting.
- Preserve and reuse existing pack-policy tolerance/currency behavior; do not hard-code new policy values.

What to build on
- Existing E3b suspension-check logic and gate results.
- Existing E4b clearance workflow/job and task-routing/notification mechanisms.
- Existing pack policy configuration, Accounting refund request/confirmation mechanism, owner statement/payment-notice delivery, and database schema.
- Extract or share gate evaluation where needed so the daily recheck and the initial clearance path cannot diverge.

Out of scope
- Clearing debt, collecting payment, issuing credits, or paying credits.
- Changing pack policy semantics or creating a new policy engine.
- Implementing payment processing or refund execution beyond requesting/reading Accounting confirmation.
- Editing existing migrations or adding unrelated schema changes.

Required tests
Add automated Go tests covering every Given/When/Then case:
1. Given one open audit and a debit of 200 above tolerance, when clearance runs, then closure is blocked, Audit and Collections each receive their own task, and the owner receives a statement and payment notice.
2. Given only a credit of 50, when Accounting confirms the requested refund and the daily job reruns, then the balance gate passes without a second refund task.
3. Given one filed but unposted final return, when the other gates pass, then the return officer receives a task and closure still waits for posting.

Also cover gate isolation (one failure does not suppress routing for another gate) and idempotent reruns for repeated failures.

Done criteria
- `gofmt -l` reports no files.
- `go vet ./...` passes.
- `golangci-lint run` passes with no new issues under the repository configuration.
- Race-enabled tests pass with the repository's test database: `go test -race ./...` using the existing test DB setup.
- Package coverage is at least 85%, and any new package is at least 90%.
- No existing migration is edited.
- No new `//nolint` directives and no `t.Skip` calls.
- No git worktree or branch is created, and no file is written outside the current directory.

Shell rules
- Run all commands from the current directory.
- Use the repository's existing scripts and environment variables for the test database.
- Do not create branches/worktrees, do not write outside the worktree, and do not run destructive commands.
- If the test database is unavailable, report the exact missing configuration instead of skipping tests.

Finish summary
Report the files changed, the tests added, the exact commands run and their results, coverage for affected packages, and any assumptions or blockers.