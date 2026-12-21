# Task E2f — Check walk-in authority and shared accounts

## Read first
No spec or doc markdown files were found in the worktree. This prompt is the requirement source for E2f. Before changing code, inspect the existing E2e walk-in submission implementation, domain model, persistence layer, risk-signal handling, and tests in your current directory so E2f reuses the established patterns instead of inventing parallel ones.

## Working constraints
- Work only in the current directory.
- Never create git worktrees or branches, and never run worktree/branch creation commands.
- Never write outside the current directory.
- Do not edit existing migration files. If schema changes are genuinely required, add a new forward migration following repository conventions.
- Do not add `//nolint` directives and do not use `t.Skip` anywhere.
- Keep changes focused on E2f; avoid unrelated refactors.

## Build on
Build on the existing E2e walk-in submission flow, including its representative identity/evidence model, submission/proposal lifecycle, bank-reference ownership/activity data, risk-signal queue, repository transactions, domain errors, and test-database harness. Reuse existing naming, error handling, and integration-test setup.

## Task scope
Implement the E2f authority and shared-account checks:

1. **Walk-in representative authority**
   - Enforce the existing walk-in submission authority requirements: representative identity evidence must meet the required valid-proof threshold, and required power-of-attorney evidence must be present/valid for walk-in submissions.
   - Bank fields must remain locked unless there is explicit digital bank authority for the representative.
   - A bank-field edit proposal without digital bank authority must be refused at the domain/service boundary with a clear domain error. The refusal must be transactional: no account, bank reference, or proposal mutation may persist, and the account must remain unchanged.

2. **Shared bank reference detection**
   - Detect when a bank reference being proposed for a TIN is already active on a different TIN.
   - When detected, mark the request as shared, emit exactly one risk signal into the existing risk-signal queue, and require bank confirmation evidence (confirmation letter) before the request can be cleared.
   - Clearing a shared request without valid bank confirmation must fail with a clear domain error and must not change the request’s shared/uncleared state.
   - Repeated evaluation of the same proposal must not create duplicate risk signals.

3. **Privacy boundary**
   - Do not expose another account holder or another TIN in owner-facing responses, errors, events, logs, or notification payloads. The shared flag and risk signal are sufficient owner-facing outcomes; internal risk tracking may reference the matched bank reference in the repository’s established minimal form.

4. **Tests**
   - Every Given/When/Then case below must be implemented as a dedicated automated test or subtest against the real service/persistence path, using the repository’s test database where the existing E2e flow uses one.
   - Add focused tests for the positive and edge paths needed to satisfy the behavior and coverage requirements without weakening the required cases.

## Required Given/When/Then tests

### Case 1 — Walk-in representative without digital bank authority
- **Given** a walk-in representative who satisfies the walk-in identity/POA requirements with 2 valid proofs but has no digital bank authority,
- **When** they propose a bank edit,
- **Then** the change is refused with the appropriate domain error, and the account remains unchanged in persistence.

### Case 2 — Shared bank reference
- **Given** a bank reference that is active on another TIN,
- **When** the owner proposes using that bank reference,
- **Then** the request is marked shared, exactly 1 risk signal is emitted to the risk-signal queue, and the request cannot be cleared without bank confirmation evidence.

## Out of scope
- Granting mandates or creating new authority grants.
- Exposing another account holder’s identity or another TIN.
- Unrelated walk-in workflow changes, unrelated schema redesign, or unrelated risk-signal features.

## Done criteria
- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes.
- `go test -race ./...` passes using the test database configuration used by the existing E2e/integration tests.
- DB-backed tests are not skipped.
- Coverage is at least 85% per affected package, and at least 90% for any new package introduced for E2f.
- No existing migrations are edited.
- No `//nolint` and no `t.Skip` are introduced.
- The two Given/When/Then behaviors above are implemented and covered by tests.

## Shell rules
- Run only commands that operate within the current directory.
- Do not initialize, switch, create, or modify git worktrees or branches.
- Do not write test artifacts, databases, or generated files outside the current directory.
- Use the repository’s existing test-database setup. If the test database is unavailable, report the exact blocker rather than skipping tests.

## Finish summary
When finished, reply with a short summary covering: what changed, the tests/commands run and their results, coverage outcome, and any remaining blockers.