# Tirion Task — E3a: Monitor returns due before suspension

## Working rules

You are running inside the item worktree, and that directory is your current directory. Work only inside it. Do not create git worktrees or branches, do not check anything out, and do not write, move, or delete files outside the current directory. Everything below happens from the repository root of this worktree.

## Spec and doc files to read

No spec or doc markdown files were found in this worktree, so there is nothing to read from the spec list. Do not invent or cite spec paths. Work from:

- the backlog item text and Given/When/Then cases reproduced in this prompt,
- the existing code, comments, and package conventions already in this repository,
- any README or in-repo documentation that already exists, read as-is rather than assumed.

Where the item leaves a detail open (for example whether "through the proposed date" is inclusive, the wording of owner notifications, or timer identifiers), follow what the existing suspension request, notification, and timer code already does, and record the choice you made in the finish summary.

## Scope

Extend the existing single-type suspension request so that it is driven by the returns actually outstanding for the target, not by a hand-entered assumption. Concretely:

1. When a single-type suspension request is submitted, obtain the list of returns due on or before the proposed suspension date from the Filing simulation.
2. Reserve the target for the duration of the request so concurrent registrations cannot race against it, using the reservation mechanism the repository already has.
3. Present the outstanding periods to the owner as part of the request, so the owner sees exactly which periods are still due.
4. Schedule and run the two timers that govern an outstanding request: the pack reminder (day 7) and the cancellation timer (day 15). The daily run must be idempotent — repeating it on days 7 and 15 must produce exactly one reminder and exactly one cancellation notice per request, never duplicates.
5. When the cancellation timer fires for a request that still has outstanding returns, send the cancellation notice, close the request, and leave the registration type `Active`.

The cancellation here is cancellation of the suspension request, not suspension or cancellation of the type. No type ever leaves `Active` in this item.

## What to build on

Reuse what already exists instead of introducing parallel machinery:

- the existing single-type suspension request aggregate, its states and transitions, and its repository;
- the existing Filing simulation client/interface — call it in a read-only, simulated mode; do not add write calls;
- the existing reservation/claim mechanism for the target;
- the existing owner notification mechanism, and the existing timer/scheduler abstraction that other timers use;
- the existing clock abstraction (inject it; never call wall-clock time directly in domain or service code that timers depend on);
- the existing persistence and migration conventions. Add new tables/columns only through the repository's established migration flow, and never edit a migration that already exists.

If any of these pieces are missing or shaped differently than expected, adapt the surrounding code to the existing patterns rather than adding a second mechanism; keep the public surface as small as the two cases require.

## Out of scope

- Filing the outstanding returns, in simulated or real mode.
- Final suspension of the type, and any transition out of `Active`.
- Multi-type suspension requests, or changes to unrelated suspension flows.
- Changes to notification wording beyond what the existing templates already support.
- Changing, replacing, or re-implementing timers that belong to other features.

## Tests — one per Given/When/Then case, plus guards

Write real tests against the test database and the existing test harness; do not skip any. At minimum:

- Given 2 outstanding returns on submission, when the request is acknowledged, then the owner sees both periods and a reminder is scheduled for day 7.
  - Assert the owner-visible request carries both outstanding periods.
  - Assert the reminder timer is scheduled for day 7 relative to acknowledgement, using the injected clock.
  - Assert the reservation on the target is taken.
- Given 1 return still missing, when daily runs repeat on days 7 and 15, then 1 reminder and 1 cancellation notice are sent, the request closes and the type remains Active.
  - Run the daily job more than once on each of those days and assert exactly one reminder and exactly one cancellation notice in total.
  - Assert the request ends in its closed state and the registration type is `Active`.

Add the guards that keep these honest:

- the boundary of "due through the proposed date" (inclusive as implemented) — a return due exactly on the proposed date is included, one due the day after is not;
- idempotent repeated daily runs before day 7 produce no reminder, and repeated runs on day 15 produce no second notice;
- a request whose outstanding returns are all satisfied before day 15 does not emit a cancellation notice and closes cleanly;
- the reservation is released or otherwise settled when the request closes;
- concurrent daily runs against the same request do not duplicate notifications (run under `-race`).

Tests must be deterministic: drive time through the injected clock, never `sleep`-based ordering, never depend on real wall-clock dates.

## Done criteria

- `gofmt -l .` reports nothing for files you touched; run `gofmt -w` on them.
- `go vet ./...` is clean.
- `golangci-lint run` is clean — no new `//nolint` directives, and no `t.Skip` anywhere in the tests you add or touch. Fix the finding instead of suppressing it.
- `go test -race ./...` passes with the test database available. Tests that need the test database must use the repository's existing test-DB configuration; do not point anything at a shared or production database.
- Coverage: at least 85% per package you touched, and at least 90% for any new package you add. Measure with the repository's existing coverage invocation.
- No existing migration file is edited. Any new schema change arrives as new migrations following the repository's naming and ordering rules.
- Nothing outside the current directory is modified, and no branches or worktrees were created.

## Shell rules

- Run every command from the current directory (the repository root of this worktree).
- Do not run network commands (`go get` that fetches new modules, `git fetch`, `curl`) unless a module is genuinely required and already available in the module cache; prefer the standard library and existing dependencies.
- Do not start long-lived servers or leave background processes running.
- Give test runs a bounded timeout (for example `-timeout 5m`) and run package-scoped test invocations while iterating, the full suite before finishing.
- Never modify files outside the worktree, and never edit the `.git` directory by hand.

## Finish summary

End with a short summary covering:

- which existing packages and types you extended, and which new files you added;
- how the outstanding-returns list is obtained from the Filing simulation and where the "through the proposed date" boundary is enforced;
- how the reservation, the day-7 reminder, and the day-15 cancellation timers are wired, and how idempotency is guaranteed;
- the two Given/When/Then tests and the extra guard tests, with the commands and results for `gofmt`, `go vet`, `golangci-lint run`, race tests, and coverage per touched/new package;
- any open detail you resolved by convention, and anything a reviewer should double-check.