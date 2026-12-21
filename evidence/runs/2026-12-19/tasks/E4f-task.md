# Tirion Task — E4f: Route single type closures through clearance

You are working inside the item worktree. Your current directory **is** the worktree. Work only in it.

## Worktree and shell rules

- Do all work in the current directory. Never create git worktrees or branches, and never write, generate, or edit files outside the current directory.
- Run every command from the current directory; do not `cd` elsewhere.
- Do not push, and do not rewrite unrelated history.
- Use only the local test database for tests; never point tests at a shared or production database.

## Specs and docs to read

There are **no spec or doc markdown files in this worktree**. Do not invent, add, or reference new spec/doc files. The authoritative description is the backlog item below. Before writing code, inspect the existing closure, clearance, register-verification, and truncation/restoration code already in the repository (use `grep`/`go list` to find the relevant packages and follow their existing patterns) so the change fits what E4e and E4b already established.

## Backlog item

**E4f: Route single type closures through clearance**
Source: roadmap. Dependencies: E4e, E4b.

Open a scoped case for compulsory or voluntary type closure through every status route. Verify the statutory ground including below-threshold cessation, require proof where no register confirms it, and reuse truncation and restoration for just that account. Adapt existing closure journeys to pass clearance and keep direct approval blocked until all gates pass. Outside scope are closing sibling accounts.

### Given/When/Then cases

1. **Given** VAT cessation below threshold without evidence, **when** a checker attempts closure, **then** VAT stays open and the case lists the missing proof.
2. **Given** 2 active types with verified VAT cessation on 18 June, **when** the case opens and is withdrawn, **then** Filing gets 1 truncation and 1 restoration for VAT alone.

## Task scope

1. **Scoped closure case.** Compulsory and voluntary single-type closure must open a clearance case scoped to that one account and that one account only. Keep the case's scope explicit so later operations cannot leak to sibling accounts.
2. **Every status route.** Route all type-closure status paths (compulsory and voluntary, and any route that currently reaches approval directly) through the clearance case flow. No route may close a type without going through clearance.
3. **Statutory ground verification.** Verify the ground for closure on each route. Below-threshold cessation is a valid ground and must be accepted when verified; do not treat it as automatically invalid because the amount is under threshold.
4. **Proof requirement.** Where no register response confirms the ground, the case must require evidence/proof. Missing or unverified proof must keep the type open and must be reported on the case as missing proof.
5. **Truncation and restoration reuse.** Reuse the existing truncation and restoration mechanism, applying it only to the account in scope. Opening a case must not truncate or restore sibling accounts.
6. **Adapt existing journeys.** Update existing closure journeys/tests so they pass through clearance gates rather than bypassing them.
7. **Gate enforcement.** Direct approval must remain blocked until all clearance gates pass (ground verified, proof satisfied where needed, case in an approvable state). Rejection or withdrawal must not approve closure.
8. **Withdrawal.** Withdrawing a scoped case must restore only what that case truncated, for that account, exactly once.

## What to build on

- The clearance case model and gate checks delivered by E4e.
- The checker-approval and evidence/register-verification flow delivered by E4b.
- The existing truncation/restoration logic and its tests — extend/reuse rather than duplicating it.
- Existing closure journey tests, adapted to pass clearance.

Follow the repository's existing package layout, naming, error handling, and test style. Prefer table-driven tests where the existing suite does.

## Out of scope

- Closing, truncating, restoring, or otherwise touching sibling accounts.
- New registers, new external integrations, or new statutory grounds beyond what the existing code models.
- Non-account or non-type closure flows.
- Editing, adding, or removing database migrations.
- UI or API surface unrelated to routing closure through clearance.

## Required tests

Write both Given/When/Then cases verbatim as executable tests:

- **VAT below threshold, no evidence:** given VAT cessation below threshold without evidence, when a checker attempts closure, then VAT stays open and the case lists the missing proof.
- **2 active types, verified cessation, withdrawn:** given 2 active types with verified VAT cessation on 18 June, when the case opens and is withdrawn, then Filing gets 1 truncation and 1 restoration for VAT alone (no truncation or restoration for the sibling type).

Also cover, with table-driven tests where appropriate:

- Each status route (compulsory and voluntary) opens/reuses a scoped case and cannot close without all gates passing.
- Below-threshold cessation with evidence is accepted; without evidence it blocks.
- Ground verified from a register does not require extra proof; no register confirmation requires proof.
- Direct approval is blocked until all gates pass, and allowed once they do.
- Opening and withdrawing are idempotent and apply truncation/restoration exactly once.
- Withdrawal before approval restores; withdrawal does not approve closure.
- Sibling-account isolation: no sibling type/account is truncated, restored, or closed.
- Errors are surfaced on the case as missing proof or blocking reasons.

## Done criteria

- `gofmt` clean (no diff).
- `go vet ./...` clean.
- `golangci-lint run` clean — do not add `//nolint` directives.
- `go test -race ./...` passes using the local test database (set the test DB env vars the repo's tests expect). Do not add `t.Skip`.
- Coverage: **≥ 85% per package** for every package you touch; **≥ 90%** for any new package.
- No migration files edited or added.
- No `nolint` comments, no skipped tests, no disabled assertions.
- Only files inside the current directory were modified.

## Finish summary

When done, reply with a short summary: what changed, the packages touched, the new/adapted tests for both Given/When/Then cases, and the results of `gofmt`, `go vet`, `golangci-lint`, the race test run, and per-package coverage.