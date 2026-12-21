# Tirion Task — E3h: Expose suspension expiry review

You are working in the crew's existing worktree. Your current directory **is** the repository root. Work **only** in this directory: never create git worktrees, never create or switch branches, and never write, move, or delete anything outside the current directory.

## Spec and doc files to read

There are **no** spec or doc markdown files in this worktree. Do not look for or cite spec/doc paths that are not present. Instead, before writing code:

- Read the existing implementations of the dependency items **E3f** and **E3c** in this tree (search for the suspension/expiry, extension-request, officer-queue, notification and configuration code they introduced) and follow their package layout, naming, error handling, routing, DTO, migration, and test conventions.
- Read the repository's test harness, configuration loading, notification/outbox mechanism, and migration conventions so this item lands consistently with them.

## Task scope

Implement the officer-facing suspension expiry review and evidenced extension flow for approved cases:

1. **Expiry warning monitor**
   - A monitor (run on a schedule or invoked through the existing background/command entry point) looks at approved cases with an active suspension/study-leave expiry.
   - The lead time is a configurable number of **warning days**; count back from the **exact expiry date** (date arithmetic on the stored expiry date, not a fuzzed month or "same day last month"). If the lead time is 30 days and the expiry date is 1 August, the trigger date is 2 July.
   - On/after the trigger date, emit exactly one **reactivation notice** to the case **owner** and expose exactly one **case** in the **officer queue** with **both referral options** (refer for reactivation and refer for closure) available.
   - The monitor must be idempotent: re-running it for the same trigger window must not duplicate notices or queue entries.
   - Before the trigger date it must do nothing at all.

2. **Evidenced extension**
   - An extension request carries its **reason** and requested **end date** from the request; persist and expose both on the case/extension record and in officer views.
   - Enforce the applicable **ceiling** (e.g. a seasonal ceiling of 6 months) and require **fresh evidence** to be supplied with the request.
   - A request that exceeds the ceiling (e.g. month 7 against a 6-month seasonal ceiling) or that omits fresh evidence must **fail** with a clear validation error and must leave the **existing expiry unchanged** (no partial write, no extension record in effect).
   - A valid request records the evidenced extension and the expiry derived from it.

3. **Officer referral**
   - From the officer queue, an officer can refer the case for **reactivation** or for **closure**, recording the referral.
   - Keep referral outcomes recorded/auditable in line with existing patterns in this tree.

## What to build on

- Extend the E3f/E3c packages, models, services, migrations, and HTTP handlers rather than creating parallel structures. Reuse the existing configuration loader for the warning-days setting, the existing notification delivery path for the owner notice, and the existing officer queue/authorization patterns.
- If schema changes are needed, add **new** migration files following the existing numbering/format; never modify an existing migration.

## Out of scope

- **Unattended approval decisions**: this item never approves, refuses, or finalises a reactivation or closure on its own. The monitor only notifies and queues; officers make decisions. Referral options are exposed and recordable; automated approval on expiry is explicitly not part of this item.
- Changes to unrelated suspension lifecycle features not reachable from this flow.

## Tests

Add tests covering every Given/When/Then case, against the real test database using the repository's existing harness:

**Case 1 — 36-month study leave, 30-day lead**
- Given 36 months of study leave expiring on 1 August and a configured 30-day warning lead,
- When the monitor runs on 1 July, then it sends nothing: no notification to the owner and no officer queue case.
- When the monitor runs on 2 July, then the owner receives exactly 1 reactivation notice, and the officer queue shows exactly 1 case for that subject, and that case exposes both referral options (reactivation and closure).

**Case 2 — ceiling and evidence enforcement**
- Given a 6-month seasonal ceiling,
- When an officer proposes month 7, then the extension fails with a validation error and the existing expiry stands unchanged.
- When an officer submits an extension without fresh evidence (including no evidence at all), then the extension fails with a validation error and the existing expiry stands unchanged.

Also add focused tests for:
- Exact-date counting at boundary days (day before trigger → nothing; trigger day → one notice; later days → still one, no duplicates on re-run).
- Valid evidenced extension within the ceiling persisting the request's reason and end date, and exposing both.
- Referral for reactivation and referral for closure each being recorded and visible on the queue case.
- Migration up/down succeeding on a fresh test database.

## Done criteria

- `gofmt -l .` reports no files (run gofmt with `-s` or the repo's configured flags).
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository's configuration — **no `//nolint` directives** added to new or changed code.
- `go test -race ./...` passes with the **test database** configured through the repository's existing mechanism; **no `t.Skip`** in new tests (skipping the database-backed suite via the harness's normal gating is fine only if the harness already does it — new tests must actually run).
- Coverage: at least **85% per package** for every package you touch, and at least **90%** for any **new** package you introduce. Measure with the repo's existing coverage command.
- No existing migration file is edited; only new migration files are added.
- No new `//nolint`, no `t.Skip`, no commented-out tests.

## Shell rules

- Run all commands from the current directory (the repository root). Do not `cd` outside it, do not create worktrees or branches, and do not write outside it.
- Use the existing test database and tooling already available in the environment; do not install new global tooling or add dependencies unless genuinely required by the task.
- Prefer the repository's existing make targets/scripts for migrations, tests, lint, and coverage.
- Keep destructive commands scoped to the test database only.

## Finish summary

When done, report briefly:
- Files added/changed (including any new migration).
- How the monitor trigger date, idempotency, queue exposure, extension validation, and referral recording were implemented.
- Test coverage numbers per touched/new package.
- Commands run and their results (gofmt, go vet, golangci-lint, race tests with the test database, coverage).