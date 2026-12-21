## Task: E2m — Clear Tier 2 changes by match or independent review

### Working directory and constraints
You are working in the current repository directory. Work only in this directory. Do not create git worktrees or branches, and do not write files or artifacts outside the current directory. Do not run commands that change the checkout to another directory. This is a dependency on E2e: build on the existing implementation rather than creating a parallel workflow.

### Spec and documentation to read
No spec or documentation markdown files exist in the worktree. Do not look for, cite, or rely on any spec file outside this prompt. Treat this prompt and the existing code as authoritative. Before implementing, inspect the existing code for:
- Tier 2 address and activity change requests,
- automated verification/check results and how they are recorded,
- change-request status transitions,
- reviewer/approval permissions and evidence storage,
- tier calculation and the existing rule for which changed tier is in control,
- audit/event recording and persistence transactions.

Use `rg` or equivalent searches in the current tree to locate these concepts. Reuse existing types, errors, repositories, and migrations wherever possible. Do not introduce a duplicate change-request or approval model.

### Scope
Implement the workflow that clears a pending Tier 2 address or activity change by either:
1. a definitive automated match, or
2. approval by an independent reviewer with documentary evidence after a failed or inconclusive automated check.

Requirements:
- A definitive automated match for a Tier 2-only pending change applies the new address or activity without human approval. Record that it was cleared by automated match.
- Failed, inconclusive, errored, unknown, or non-definitive check results must not auto-apply. They route the change to independent review.
- For a failed or inconclusive check, the old value remains effective until a valid independent review approval applies the change.
- The contributor/requester must not be able to approve their own change, even if they also hold a reviewer role.
- An independent reviewer must provide documentary evidence. Approval without evidence must fail and leave the old value effective.
- A valid independent review approval with evidence applies the change without requiring a successful repeat automated check.
- Enforce the existing highest-changed-tier rule: a Tier 2 definitive match must only auto-apply when Tier 2 is the controlling tier for the change set. Do not let a Tier 2 automated result apply or bypass controls for a higher-tier change in the same change set.
- Apply state changes and audit records atomically in one database transaction. Guard against duplicate/racing auto-apply and review decisions so the effective value changes once.
- Validation failures, forbidden approvals, and missing evidence must not mutate the effective value or mark the change applied.
- Support both address changes and activity changes.

### Out of scope
- Changing requirements, verification rules, approval rules, or evidence rules for Tier 1 or Tier 3.
- Changing tier definitions or tier ordering.
- Backfilling or rewriting historical changes.
- Building external document storage or upload infrastructure; store documentary evidence as structured metadata/reference using the existing persistence approach.
- Unrelated address/activity validation, UI, or reporting changes.
- Editing any existing migration file. If a schema change is genuinely required, add a new migration using existing conventions.

### Required tests
Add Go tests that map every Given/When/Then case below. Use real PostgreSQL with the repository's test database setup for persistence and state-transition coverage; use fakes only where needed to control the automated check and reviewer inputs. Tests must be deterministic and must not rely on sleeps or external network calls.

1. **Definitive match applies without human approval**
   - Given a pending Tier 2 address change (and separately a Tier 2 activity change) with the old value effective,
   - when the automated check returns a definitive match,
   - then the new value becomes effective, the change is marked applied, and no human approval or reviewer action is recorded.
   - Assert the audit record identifies the automated match as the clearing source.

2. **Failed or inconclusive check blocks contributor approval**
   - Given a pending Tier 2 change whose automated check returned failed (and separately inconclusive),
   - when the contributor/requester attempts to approve it, including when they hold a reviewer role and provide evidence,
   - then approval fails with an authorization/independence error, the change remains pending, and the old value remains effective.

3. **Reviewer without documentary evidence cannot approve**
   - Given the same pending failed/inconclusive Tier 2 change,
   - when an independent reviewer attempts approval with nil, empty, or blank documentary evidence,
   - then approval fails with an evidence-validation error, the change remains pending, and the old value remains effective.

4. **Independent reviewer with evidence applies without repeat check**
   - Given a pending Tier 2 change whose automated check failed or was inconclusive,
   - when an independent reviewer approves it with valid documentary evidence,
   - then the new value becomes effective, the approval record includes the reviewer identity and evidence reference, and no repeat automated check is required or invoked.
   - Use a checker fake that fails the test if it is called during approval, or assert the recorded check count does not increase.

5. **Highest changed tier stays in control**
   - Given a change set containing a Tier 2 change plus another changed requirement governed by a higher-control tier according to the existing tier ordering,
   - when the automated check returns a definitive match for the Tier 2 portion,
   - then the change set is not auto-applied, remains governed by the highest changed tier, and the Tier 2 value does not bypass that control.
   - Also verify that a Tier 2-only change set still auto-applies on definitive match.

6. **Duplicate decisions do not double-apply**
   - Given a Tier 2 change already applied or already routed through review,
   - when a duplicate definitive match or duplicate review approval arrives,
   - then the effective value remains correct, the change is not applied twice, and duplicate audit transitions are not written.

### Done criteria
- `gofmt -l .` produces no output.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with no new findings.
- Race-enabled tests pass against the test database: `go test -race ./...` (using the test database configuration already expected by the suite; never point tests at production).
- Coverage is at least 85% for every package you modify or add, and at least 90% for any new package you add. Measure per package, not only repository-wide.
- No existing migration file is edited. Any new migration is additive and follows repository conventions.
- No lint suppression directives (`//nolint`, `//lint:ignore`, or similar) and no `t.Skip`, `t.Skipf`, `t.SkipNow`, or conditional skipping of required tests.
- Tests clean up their database state and remain deterministic under `-race`.
- If a command cannot run because a dependency or database is unavailable, report the exact command and failure rather than weakening tests or skipping them.

### Shell rules
- Run commands from the current repository root only.
- Do not create git worktrees or branches.
- Do not write outside the current directory.
- Use the test database for all database-backed tests; do not run destructive commands against non-test databases.
- Avoid leaving background processes running. If you start a test database or service, stop it before finishing.
- Prefer running targeted tests first, then the full required verification commands.

### Finish summary
Keep the final summary short and include:
- files and packages changed,
- behavior implemented for automated match, review approval, evidence checks, and highest-tier control,
- tests added and the results of gofmt, go vet, golangci-lint, race tests, and per-package coverage,
- any added migration (if any),
- residual risks or commands that could not be run.