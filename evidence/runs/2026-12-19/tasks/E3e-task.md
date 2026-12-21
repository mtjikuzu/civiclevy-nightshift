# Tirion task: E3e — Let owners request suspension and prepare returns

You are in the item worktree. Work only in the current directory. Do not create or remove git worktrees, do not create branches, and do not write outside the current directory.

## Read first

No spec or doc markdown files exist in this worktree. Treat this prompt, the backlog description below, and the existing code as the source of truth.

- Backlog item: E3e — Let owners request suspension and prepare returns.
- Dependency: E3a. Inspect the existing E3a implementation before changing anything, especially the owner/period/return model, the simulated Filing integration, persistence and migration conventions, notification/outbox conventions, and the existing day 7 and day 15 monitor and daily job.
- If conventions are ambiguous, follow the nearest existing E3 code and record the assumption in your finish summary.

## Task scope

1. **Add an owner suspension request** with a requested dated temporary halt. Persist the request with the owner, requested halt date, status, prerequisite state, reminder/notice state, timestamps, and cancellation reason as needed by the existing model. Use a new migration if schema changes are required; never edit an existing migration.

2. **On submission, prepare missing returns through the requested date before listing prerequisites.**
   - Ask the simulated Filing integration to prepare any missing pre-populated returns for periods through the requested halt date.
   - Do not file returns on the owner’s behalf. Preparing a return means creating/pre-populating it, not filing it.
   - Do this before computing and returning the prerequisite list.
   - Make preparation idempotent: an already-prepared return must not be prepared again.
   - After preparation, list all unfiled periods through the halt date as prerequisites in the acknowledgement.
   - Include the day 7 reminder in the acknowledgement, using the existing E3a monitor scheduling/reminder conventions.

3. **Reuse and extend the existing day 7 and day 15 monitor.**
   - Do not duplicate the monitor or invent a parallel scheduler.
   - Day 7: remind the owner when prerequisites remain unfiled, using the existing monitor behavior.
   - Day 15: cancel the suspension request only when a prerequisite captured for the request is still unfiled.
   - A later period outside the request’s prerequisite set must not cause cancellation.
   - Cancellation must produce exactly one owner notice per request, even if the daily job runs again. Persist or otherwise enforce idempotency.
   - Expose submission through the existing owner-facing service/handler pattern used by adjacent E3 features.

4. **Build on existing code.** Reuse the existing E3a monitor, daily job, notification mechanism, persistence patterns, migration tooling, and test database harness. Use the existing simulated Filing adapter if present; otherwise add a small simulated adapter consistent with E3a. Do not refactor unrelated packages.

## Out of scope

- Filing returns on the owner’s behalf or submitting anything to an external filing authority.
- Changing the day 7/day 15 timing semantics beyond wiring suspension requests into the existing monitor.
- UI work, authentication changes, unrelated refactors, or editing existing migrations.
- Creating a second scheduling system or bypassing the existing monitor/daily job.

## Required tests

Every Given/When/Then case must be implemented as an executable test against the real PostgreSQL test database and the simulated Filing adapter.

1. **`TestSubmissionPreparesMissingReturnOnceAndListsBothPrerequisites`**
   - Given two unfiled periods through the proposed halt date, including one missing return.
   - When the owner submits the suspension request.
   - Then simulated Filing prepares the missing return exactly once, no already-prepared return is prepared again, the acknowledgement lists both unfiled periods as prerequisites, and the acknowledgement includes the day 7 reminder.
   - Assert preparation occurs before the prerequisite list is produced and that no return is filed.

2. **`TestDay15CancelsOnlyForUnfiledPrerequisiteAndNotifiesOnce`**
   - Given one later period outside the request’s prerequisite set and one prerequisite still unfiled on day 15.
   - When the daily monitor job runs.
   - Then only the unfiled prerequisite causes cancellation, the later period is not a cancellation cause, and the owner receives exactly one cancellation notice.
   - Run the daily job again and assert no second notice is sent and no duplicate cancellation is recorded.

Add supporting unit/integration tests for day 7 reminder idempotency, the all-prerequisites-filed no-cancellation path, boundary dates, and repeated submission/rerun behavior as needed to meet coverage. Supporting tests must not weaken the two required cases above.

## Done criteria

- `gofmt` is clean for changed Go code.
- `go vet ./...` passes.
- `golangci-lint run` (or the repository’s existing lint command) passes with no new issues.
- Tests pass with the race detector and the repository’s PostgreSQL test database, e.g. `go test -race ./...` with the existing test database configuration.
- Coverage is at least 85% for every touched package and at least 90% for every new package, checked with the repository’s coverage tooling.
- No existing migration is edited. Any schema change is a new migration.
- No `//nolint` directives are added.
- No `t.Skip` is added.
- All required Given/When/Then tests above are present and passing.

## Shell rules

- Run commands from the current working directory only; never `cd` outside it.
- Never create git worktrees or branches, and never run commands such as `git worktree add`, `git worktree remove`, `git checkout -b`, or `git switch -c`.
- Do not write files outside the current directory.
- Use non-interactive commands. Do not require network access.
- Use the existing isolated test database/schema harness. Do not modify non-test data.
- If a migration is needed, create a new migration only; do not edit existing migrations.

## Finish summary

Return a short summary listing: behavior implemented, migration added or why none was needed, tests added, commands run and their results, coverage per touched/new package, and any assumptions made where repository conventions were ambiguous.