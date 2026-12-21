# Task: E4b — Request final periods and restore them on withdrawal

## Workspace rules

- Work only in your current directory.
- Never create git worktrees or branches.
- Never write files outside the current directory.
- Do not modify anything outside this worktree.

## Spec and docs to read

No spec or doc markdown files were found in the worktree. Do not invent or reference any spec/doc path. The authoritative specification for this task is the backlog item description and the Given/When/Then cases below.

Before implementing, inspect the existing code to understand:

- The E4a clearance-opening flow and target/model types it touches.
- The existing case commit, rejection, and withdrawal flows.
- The existing Filing instruction queue and its idempotency conventions.
- The existing pack due interval / period schedule logic used for VAT.
- The existing persistence and test database setup.

Use repository search to locate these; do not assume file paths.

## Task scope

Implement E4b:

1. When clearance opens, the target must be locked.
2. When a case commits, queue a Filing instruction that:
   - Truncates the current period to the final period ending on the effective date.
   - Cancels later periods from the next period boundary onward.
   - Generates missing final returns using the pack due interval.
3. When a case is rejected or withdrawn:
   - Queue a restoration instruction to Filing.
   - Release the target lock so the target is available again.
4. Replayed operations must be idempotent:
   - Replaying commit must not queue duplicate final-period instructions.
   - Replaying withdrawal/rejection must queue exactly one restoration instruction for the case.
   - Replaying must not leave the target locked or incorrectly unlocked.

## Build on

- Reuse the E4a target-lock mechanism and clearance state transitions rather than creating a parallel locking model.
- Reuse the existing Filing instruction queue abstraction and its deterministic idempotency-key pattern.
- Reuse the existing pack due interval and period schedule types.
- Reuse existing transaction/outbox conventions so the case state change, lock change, and queued instruction are consistent.
- Keep the implementation package-local and idiomatic to the surrounding code.

## Out of scope

- Calculating tax.
- Storing returns.
- Changing pack definitions beyond reading the existing due interval.
- Editing existing migration files. If a schema change is genuinely required, add a new migration following repository conventions.

## Required Given/When/Then tests

Implement both cases as automated tests. Use the repository's existing test database conventions and do not skip database-backed tests.

### Case 1 — commit requests the final period

- **Given** a monthly VAT target and a case opened on 18 June, effective that day.
- **When** the case commits with a 10-day due interval.
- **Then** the Filing instruction:
  - Covers the final period from 1 June to 18 June.
  - Has due date 28 June.
  - Cancels periods from July onward.
- Also assert the target is locked while the case is active.

### Case 2 — withdrawal restores the target

- **Given** a pending case.
- **When** withdrawal is replayed.
- **Then** Filing receives exactly one restoration instruction for that case.
- And the target is available again — the lock has been released.
- Replay must not enqueue a second restoration.

Add additional tests as needed to cover the rejection path, idempotent commit replay, lock release, and due-date calculation.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes using the repository's configuration.
- `go test -race ./...` passes with the repository's test database enabled. Do not exclude or skip database tests.
- Coverage:
  - Every package you modify must be at least 85% covered.
  - Any new package must be at least 90% covered.
  - Measure with `go test -cover` (or a coverprofile), not by inspection.
- No existing migration files are edited.
- Do not add `//nolint` directives.
- Do not add `t.Skip`, `t.Skipf`, or equivalent test bypasses.
- No unrelated refactors or formatting-only changes outside the touched code.

## Shell rules

- Run all commands from the current directory.
- Do not `cd` outside the worktree.
- Do not create worktrees or branches.
- Do not write, move, or delete files outside the current directory.
- Use the repository's existing Go toolchain, linter, and test database configuration.
- After changes, verify with `git status` that only intended files inside this worktree were changed.

## Finish summary

Return a short summary containing:

- What was implemented.
- Tests added and the exact commands run.
- Coverage results for modified/new packages.
- Whether any new migration was added (and why).
- Any remaining limitations or unresolved issues.