# Task: E2d — Verify replacement identity documents

## Workspace rules
Work only in the current directory. Do not create git worktrees or branches. Do not write outside the current directory.

## 1. Read first
No spec or doc markdown files were found in the worktree for this item. Do not invent or reference spec/doc paths. Treat this prompt and the existing code/tests as the specification.

Before changing code, inspect the existing E2b identity verification, document-key, duplicate screening, review/approval, statutory-event, evidence, individual/TIN, and audit code to match existing conventions, APIs, and error handling.

## 2. Task scope
Implement replacement verification for an individual's active verified identity document.

An active individual has a current verified document key used by duplicate and identity checks. A replacement key may become current only when all of the following are true:

- The change is requested through an authenticated statutory event.
- The event is for the individual and has persisted evidence.
- The request is not an ordinary edit to an identifier. Ordinary identifier edits must not change the verified key through this path.
- Duplicate screening is rerun against the candidate key, including archived document keys, and finds no blocking duplicate.
- Identity checks are rerun and pass.
- An independent approver approves the swap. The approver must not be the requester and must have the required permission; self-approval is rejected.
- Only after approval is the active key swapped. Until then, the original key remains current.

On a successful swap, archive the previous verified document instead of deleting it. Archived documents must remain searchable for duplicate screening. Record audit entries for request, validation failure, screening result, approval/rejection, and key swap. Failures must not partially swap, archive, or mutate the current key.

If schema changes are required, add a new migration following repository conventions. Do not edit existing migrations.

## 3. What to build on
Build on the existing E2b identity verification, duplicate screening, review/approval, statutory-event, evidence, and audit mechanisms. Reuse existing repositories, services, domain types, and error patterns rather than creating parallel workflows. Keep any new public API consistent with existing handlers/commands and authorization checks.

## 4. Out of scope
- Ordinary edits to identifiers, including typo-style changes outside the authenticated statutory-event path.
- Issuing another TIN.
- General document upload, OCR, or unrelated identity workflows.
- Changing unrelated verification, screening, or TIN behavior.

## 5. Required tests
Implement every Given/When/Then case as an automated test.

1. `TestReplacementDocument_OneDigitChangeWithoutCorrectionEventFails`
   - Given an active individual with a verified card key.
   - When an officer submits a replacement changing one digit of the card key without a correction statutory event.
   - Then the request fails, the original card key remains current, no swap/archive occurs, and the rejection is auditable.

2. `TestReplacementDocument_DocumentedCitizenshipChangeSwapsAfterScreeningAndReview`
   - Given an active individual with a verified passport key and a documented citizenship change to a card with evidence.
   - When the new card key clears duplicate screening and receives independent review approval.
   - Then the card key becomes current, the passport is archived, and the archived passport remains searchable for duplicate screening.

Also cover the guards that make the above safe: unauthenticated statutory event rejected, missing evidence rejected, duplicate screening hit prevents swap, self-approval rejected, and a pending request leaves the original key current.

## 6. Done criteria
- `gofmt` produces no changes.
- `go vet ./...` passes.
- `golangci-lint run` passes with no new issues.
- Race tests pass using the repository's test database setup: `go test -race ./...`.
- Coverage is at least 85% per package and at least 90% for any new package. Report the measured coverage.
- Existing migrations are not edited. If schema changes are needed, they are added as a new migration.
- No `//nolint` directives and no `t.Skip`/`t.Skipf`.
- All behaviors above are covered by tests, including failure atomicity and archived-document duplicate searchability.

## 7. Shell rules
- Run commands from the current directory.
- Use `set -euo pipefail` in shell scripts.
- Do not use `sudo`, install packages, access the network, modify host configuration, or touch any database other than the isolated test database.
- Do not run destructive commands outside normal build/test operations.
- Do not commit secrets or rely on ad hoc environment changes; use the repository's existing test configuration.

## 8. Finish summary
Return a short summary covering: what changed, tests/commands run, measured coverage, whether a new migration was added, and any remaining risks or follow-ups.