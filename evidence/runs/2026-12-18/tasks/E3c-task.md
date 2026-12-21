# Tirion Task — Backlog E3c: Track suspension expiry

## Worktree and shell rules

- Work **only** in your current directory (the item worktree). Do not create git worktrees, branches, tags, or stashes. Do not write, copy, or generate files anywhere outside the current directory.
- Run every command from the current directory. Do not `cd` out of it. Do not install global tooling or fetch anything from the network.
- Use the repository's existing Makefile/script targets and the already-configured test database connection (read how existing tests obtain their DSN and reuse it). Never point tests at a shared or production database.
- Do not modify CI configuration, linter configuration, or existing migration files.

## Spec and docs to read

- No spec or doc markdown files were found in the worktree for this item. Do not invent or reference spec/doc file paths.
- Treat this prompt and the item description as the authoritative requirement, and the existing codebase as the authoritative convention source. Before writing code, read the packages that implement the E3b suspension lifecycle (status model, suspension reasons, reason-specific end-date rules, extension/evidence handling), the pack/configuration loader for the example pack, the daily job/scheduler entry point, the owner-notification path, and the case-officer task/review-queue path.

## Task scope

Implement expiry tracking for suspensions:

1. **Reason-specific end-date and extension validation.** Each suspension reason carries a maximum duration (the example pack defines a 36-month limit for study leave). Validate the requested end date against the limit for the reason, and validate that an extension request carries the required evidence for that reason before it is accepted. Rejections must surface as typed/domain validation errors with a stable, machine-checkable reason, to the same standard as existing suspension validation.
2. **Pre-expiry warnings.** A daily job warns the owner and the case officer before expiry. Under the example pack the lead time is 30 days; make the lead time configurable per pack rather than hardcoded.
3. **Idempotency.** The daily job must be safe to run repeatedly on the same day and across days: the owner receives exactly one warning per suspension per warning window, and the case officer receives exactly one review task per suspension per warning window. Enforce this with a durable dedupe key (for example a uniqueness constraint or upsert on suspension + warning kind + window) rather than in-memory state.
4. **Expiry review flag.** When a suspension reaches its end date with no accepted extension and no closure, the suspension's type must remain `Suspended` and the suspension must be flagged for review (and the case officer's review queue must show it). Flagging is recorded durably and is itself idempotent.
5. **Clock injection.** All date arithmetic (end-date validation, lead-time windows, "has expiry passed") must be driven by an injectable clock so tests control "today". Avoid timezone ambiguity: perform day-level comparisons in a single, explicitly chosen location.

## What to build on

- Reuse the existing suspension model, status/type values, and reason catalogue from E3b rather than introducing parallel types.
- Reuse the existing pack configuration mechanism for the example pack; add the lead-time setting there under the existing configuration conventions instead of a new config system.
- Reuse the existing daily job/scheduler registration and the existing owner-notification and case-officer task/review-queue abstractions. Do not introduce a second notification or task mechanism.
- Follow existing migration conventions: add **new** migration files only, sequential and consistent with prior numbering and style. Never edit an existing migration. If the schema already carries what you need (e.g. an existing flag/column plus a suitable unique constraint), prefer adding only what is required.
- Follow existing repository/package layout, error-handling style, logging style, and test helper conventions (fixtures, test DB setup, pack fixtures).

## Out of scope

- Automatic reactivation of suspended owners and any automatic deregistration decision. At expiry the type stays `Suspended`; the job only warns, creates the officer review task, and flags the suspension for review.
- Any workflow that resolves the review flag, accepts/rejects extensions, or reverses a suspension — those human decisions already exist or are handled elsewhere.
- Changing the notification transport, the task-queue backend, or the scheduler framework.
- New HTTP/RPC endpoints beyond what is strictly needed to expose validation errors through the existing surface; if the existing surface already returns validation errors, extend it in place.

## Behaviour and tests

Every Given/When/Then case below must exist as an executable test (integration-style against the test database where persistence or the job is involved, unit tests for pure date/validation logic). Add these supporting cases as well.

1. **Given** a study leave limit of 36 months, **when** a 37-month request is submitted, **then** the end date is refused.
2. **Given** 30 days left on approved leave, **when** the daily job runs twice, **then** the owner receives 1 warning and the officer receives 1 review task.
3. **Given** no extension or closure by expiry, **when** the job runs, **then** the type remains `Suspended` and is flagged for review.

Supporting cases:

4. **Given** a study leave limit of 36 months, **when** a request ending exactly at 36 months is submitted, **then** it is accepted (boundary is inclusive at the limit, exclusive beyond it).
5. **Given** an extension request for a reason that requires evidence, **when** it is submitted without evidence, **then** it is refused with a validation error distinct from the duration error.
6. **Given** an extension request with required evidence and an end date within the reason's limit, **when** it is submitted, **then** it is accepted and the effective end date is updated.
7. **Given** 31 days left on approved leave (just outside the lead time), **when** the daily job runs, **then** no warning is issued and no review task is created.
8. **Given** 30 days left, **when** the daily job runs on the next day as well, **then** the owner still has exactly 1 warning and the officer exactly 1 review task for that warning window.
9. **Given** a suspension already flagged for review at expiry, **when** the job runs again, **then** it remains `Suspended`, the flag is unchanged, and no duplicate review task is created.
10. **Given** an extension accepted before expiry, **when** the job runs at the original end date, **then** the suspension is neither flagged for review nor warned, and the new end date governs.
11. **Given** a suspension closed before expiry, **when** the job runs, **then** no warning, review task, or review flag is produced.
12. **Given** the example pack is loaded, **when** the lead time is read, **then** it is 30 days; **and given** a pack that configures a different lead time, **when** the job runs, **then** that lead time is honoured.

Test the expiry flag and the warning/task creation through the real job entry point against the test database, not by calling helpers directly, so idempotency and transaction behaviour are exercised.

## Done criteria

- `gofmt -l` reports no files.
- `go vet ./...` is clean.
- `golangci-lint run` is clean. Do not add `//nolint` directives, and do not add `t.Skip` (or any other skip mechanism) to tests.
- `go test -race ./...` passes against the test database, including the new tests for all cases above.
- Coverage: at least **85%** per changed package, and at least **90%** for any new package you introduce.
- No existing migration file is modified; any new migration is additive and applies cleanly to a fresh database.
- Out-of-scope behaviour (automatic reactivation, deregistration) is not implemented and no existing behaviour is changed beyond what the cases require.

## Finish summary

End with a short summary listing: the packages/files added or changed, any new migration and what it adds, how idempotency and the injectable clock are implemented, the test cases added mapped to the Given/When/Then numbering above, and the final `gofmt` / `go vet` / `golangci-lint` / `go test -race` / per-package coverage results.