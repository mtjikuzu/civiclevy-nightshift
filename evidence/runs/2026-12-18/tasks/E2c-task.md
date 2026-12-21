# Tirion Task — E2c: Guard changes of legal form

## Repository and workspace rules

- You are running inside the item worktree, which is already your current directory. Work **only** in the current directory.
- Never create git worktrees or branches. Never write outside the current directory.
- Never edit existing migration files. If a schema change is genuinely required, add a new migration; prefer to reuse the existing schema.
- Do not add `//nolint` directives and do not call `t.Skip`.

## Spec and documentation to read

No spec or doc markdown files were found in this worktree for this item, so there is nothing to read up front. Before writing code, read the existing implementation you are building on (see "What to build on") and follow its conventions. The authoritative behavior for this item is the Description and the Given/When/Then cases below.

## Task scope

Apply the **pack transition matrix** and **eligibility guards** when a legal-form change is **submitted** and again when it is **approved**.

- A change of legal form proposal must be validated against the transition matrix for the party's current pack: transitions the pack marks as prohibited must be rejected with an error that identifies the specific blocked transition (source form, target form, and the pack/rule that blocks it).
- A change that would invalidate any **open or current tax type** of the party must be rejected. Closed tax types do not block the change.
- The same guards must run at approval time, not only at submission time. A proposal that was valid when submitted must not be applied if, at approval time, the party now has an open tax type the change would invalidate, or if the transition is no longer allowed.
- A rejected proposal must leave the party's legal form and all related state unchanged; the rejection must be transactional (no partial writes).
- The rejection/acceptance must be observable: return a typed, distinguishable error (or domain error kind) for "prohibited transition" versus "invalidates active tax type" so callers and tests can tell them apart, and ensure the error carries enough detail to identify the blocked transition or the invalidated tax type(s).

## What to build on

- The pack transition matrix and eligibility guard logic delivered by **E2b**. Reuse it; do not reimplement the matrix. If the existing guard API does not expose the blocked transition or the invalidated tax types, extend it rather than duplicating logic.
- The tax-type lifecycle / party model delivered by **E0b** (including which tax types are considered open/current versus closed, and how they are queried).
- The existing submission and approval paths for legal-form changes (handler/service/repository layers) and their existing error and transaction conventions.
- Existing pack test fixtures and builders. Add new fixtures only where the matrix or tax-type scenarios need them; keep fixtures table-driven and reusable.

## Out of scope

- Automatically closing tax types when a legal-form change is applied. Rejection is the required behavior; never auto-close.
- Changing the party kind (e.g. converting the party between kinds). Only the legal form changes.
- Any new pack matrix rules or new tax-type semantics.

## Tests — every Given/When/Then case

Write these as real, executable tests (no skips), using the test database for the persistence-level cases.

1. **Prohibited transition on submission**
   - Given a party with legal form *trust* under a pack whose transition matrix prohibits *trust → private company*,
   - When an officer proposes the change to *private company*,
   - Then the call fails with the prohibited-transition error, the error identifies the blocked transition (source and target form, and the pack/rule),
   - And after the call the party's legal form is still *trust* and no change record or other state was persisted.

2. **Invalidates an active tax type — submission rejected, later attempt accepted**
   - Given a party whose legal form change is allowed by the matrix but would invalidate exactly **one** tax type, and that tax type is currently **open/current**,
   - When the change is submitted **before** that tax type closes,
   - Then the call is rejected by the tax-type eligibility guard, the error identifies the invalidated tax type, and the party is unchanged.
   - When the same change is submitted **after** that tax type has closed (using the same pack/party setup, with the tax type closed),
   - Then that attempt passes this guard (it is accepted by submission, subject to the other guards), i.e. only the second attempt passes.

3. **Approval-time guard (both guards)**
   - Given a change proposal that passed submission guards,
   - When it reaches approval at a time when a tax type it would invalidate has become open/current (or the transition is no longer permitted by the pack),
   - Then approval fails with the corresponding guard error and the party's legal form remains unchanged.

4. **Happy path**
   - Given a pack where the transition is allowed and no open tax type would be invalidated,
   - When the change is submitted and then approved,
   - Then the proposal is created, approval succeeds, and the party's legal form is updated to the target form.

Add table-driven coverage for other prohibited/allowed pairs from the pack fixture matrix so the guard is exercised across forms, not just the trust → private company case.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository configuration (no new suppressions, no `//nolint`).
- `go test -race ./...` passes against the test database (set the usual test database environment variables; do not skip database tests).
- Coverage: at least **85%** per package you touched, and at least **90%** for any package you create.
- No existing migration files are modified; no `t.Skip`; no `//nolint`.
- All four Given/When/Then cases above exist as named, runnable tests and pass.

## Shell rules

- Run commands from the current directory only.
- Use `go test -race` for test runs; do not disable the race detector.
- Do not run `git worktree`, `git branch`, `git checkout -b`, or any command that writes outside the current directory.
- Do not use `sudo` or install global tooling; use the Go and lint toolchain already available.

## Finish summary

When done, report concisely: which packages/functions you changed, how the pack transition matrix and eligibility guards are invoked at both submission and approval, the new/changed error types, the new tests mapped to each Given/When/Then case, and the final results of gofmt, go vet, golangci-lint, race test run, and per-package coverage.