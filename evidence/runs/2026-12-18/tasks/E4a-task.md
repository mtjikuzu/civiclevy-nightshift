# Tirion Task — E4a: Verify grounds for deregistration

## Working directory and hard rules

- You are already inside the item worktree. Work **only in the current directory**. Treat the current directory as the repository root.
- **Never** create git worktrees, branches, tags, or stashes. Never `cd` outside the current directory. Never write, create, or modify files outside the current directory.
- Do not run `git commit`, `git push`, or any history-rewriting command. Leave all changes in the working tree.
- Do not run commands that mutate the whole machine (no global installs, no `go env -w`, no edits to files under `$HOME`, `/tmp` artifacts are fine only if removed before finishing).

## Spec and documentation to read

No spec or documentation markdown files exist in this worktree — do not invent, reference, or create any spec/doc markdown path. Everything you need is in this brief plus the conventions already present in the repository. Before writing code, read the existing deregistration / taxpayer-registry packages, their tests, their migrations, and any repository-level contribution or agent instructions that already exist in the tree, and follow their structure, naming, error style, and layering exactly. Do not add new documentation markdown files.

## Dependencies already in the tree

- **E2a** and **E1c** are merged. Build on the existing deregistration case model, taxpayer/TIN handling, evidence/document attachment model, verification/check records, and the existing persistence and service layering. Reuse the existing repository patterns, transaction helpers, error types, and test fixtures/helpers rather than introducing parallel abstractions.

## Task scope

Implement verification of the grounds for deregistration — covering both a **taxpayer (individual)** closure and a **single-type entity (company)** closure — with a general applicability rule: grounds must be established either by a **local civil-registry / company-register check** or by **mandatory documentary evidence**.

Deliver, in the existing layering:

1. **Verification grounds model.** A way to record a verification result for a deregistration case, capturing at minimum: which ground was verified (death of the individual, liquidation/closure of the entity, or other existing grounds already modelled), the source of confirmation (local register check vs. documentary evidence), the outcome (confirmed / pending / rejected / blocked-missing-proof), and the evidence references the decision relied on. Keep it consistent with how the existing case and evidence records are shaped.

2. **Mandatory documentary evidence rules.** For a company seeking liquidation, a **liquidator certificate** is mandatory evidence. More generally, each ground has a required-evidence checklist; when a required item is absent and no register confirmation exists, the verification must report exactly which proofs are missing. A case whose mandatory proof is missing is **not allowed to proceed**: expose this as a domain-level blocking state and a domain/sentinel error (not an HTTP-only or handler-only check), and ensure the persisted case records the missing-proof state so it survives a reload.

3. **Event metadata for civil confirmation.** When death is confirmed, retain the **event date** and the **executor details/reference** on the verification record, linked to the **same individual TIN** — no new taxpayer record, no TIN change, no duplicate case. Store the death date as a calendar date so it round-trips without a timezone shift.

4. **Persistence.** Add repository methods and PostgreSQL storage for the new verification state, metadata, and missing-proof details. If schema change is required, add a **new** migration following existing migration conventions; **never edit an existing migration**.

5. **Service/handler wiring.** Expose the verification path through the existing service layer (and API/handler layer if the existing deregistration flow already has one), returning the missing-proof details in a way callers can act on. Keep the blocking rule enforced in the domain/service layer so every entry point gets it.

## What to build on

- Existing deregistration case entity/table and its state machine or status transitions.
- Existing taxpayer/TIN identity model and lookup by TIN.
- Existing evidence/document attachment model and its validation conventions.
- Existing verification/check record abstractions from E2a/E1c; extend rather than duplicate.
- Existing error conventions (sentinel/typed errors mapped in the transport layer), transaction handling, and test-database helpers.

## Out of scope

- Handling estates, inheritance, or succession of representatives after death.
- Deciding or computing tax clearance / settlement of liabilities.
- Any change to unrelated taxpayer registration flows.
- Front-end/UI work, external registry client integrations against real networks (use fakes/stubs and injected interfaces), and backfilling historical data.

## Required tests — every Given/When/Then case as a test

Write real, executing tests (unit + database-backed, using the repo's test-database helper). No skipping, no stubbing out the assertions.

**Case 1 — missing liquidator certificate blocks a liquidation**
- *Given* a company (single-type entity) deregistration case seeking liquidation with **no registry confirmation**, *when* it is captured **without a liquidator certificate**, *then* the case identifies the missing proof and **cannot proceed**.
- Assert: the verification result carries the missing-proof details naming the liquidator certificate (from the mandatory-evidence checklist), the case is in the blocked/not-proceeding state, an error is returned from the proceed transition, and both the missing-proof details and blocked state are still present after reloading the case from the database.
- Also assert the positive control: when a register confirmation **is** present (or the liquidator certificate is attached), the same case is allowed to proceed.

**Case 2 — confirmed death retains event date and executor on the same TIN**
- *Given* confirmation of death on **4 May** with an **executor reference**, *when* the case is verified, *then* the case retains that **event date** and the **executor** details against the **same individual TIN**.
- Assert: after reload, the verification record's outcome is confirmed, the event date equals 4 May of the test's year (calendar-date equality, no off-by-one from timezone conversion), the executor reference round-trips unchanged, the verification is linked to the original TIN, and no second taxpayer record, TIN change, or duplicate verification for that case was created.

Add supporting tests for the new service/repository logic (each required-evidence rule, the register-confirmation alternative path, the rejected outcome, and validation of an unconfirmed/pending state) so coverage targets are reachable.

## Done criteria

- `gofmt -l` reports no files (format all Go code you touched with `gofmt -w`).
- `go vet ./...` passes with no findings.
- `golangci-lint run ./...` passes with no findings.
- `go test -race ./...` passes against the test database (set the test DB environment variables the repository's existing tests expect; do not point tests at a non-test database). Both Given/When/Then tests above must run and pass under `-race`.
- Coverage: **≥ 85% per package** for every package you changed, and **≥ 90%** for any new package you introduce. Measure with `go test -coverprofile` and verify per-package numbers before finishing.
- **No existing migration files are edited.** Only additive migrations if needed.
- **No `//nolint` directives**, no `t.Skip`, no disabled tests, no commented-out assertions.
- No new spec or documentation markdown files.

## Shell rules

- Run all commands from the current directory (repository root), e.g. `go build ./...`, `go test -race ./...`, `golangci-lint run ./...`.
- Never `cd` above or outside the current directory; never operate on paths outside it.
- No `git worktree`, `git branch`, `git checkout -b`, `git switch -c`, `git commit`, or `git push`.
- Keep commands non-interactive and reasonably scoped; clean up temporary files you create.

## Finish summary

End with a short summary (about 10–15 lines) covering: what you added or changed (domain rules, service, repository, migration), which existing E2a/E1c pieces you reused, the two Given/When/Then tests and how to run them, the exact commands you ran with their results, per-package coverage figures, and anything you deliberately left out of scope or found ambiguous.