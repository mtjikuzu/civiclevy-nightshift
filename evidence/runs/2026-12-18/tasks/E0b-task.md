# Task E0b — Evaluate customs eligibility under a cost limit

You are working in your current directory, which is the repository worktree for this item. Work only inside that directory: do not create git worktrees or branches, do not switch branches, and do not write, clone, or generate anything outside the current directory. Do not run commands that change files elsewhere on the machine.

## Spec and docs to read

No spec or doc markdown files were found in this worktree, so this prompt plus the existing code and tests are the specification. Before changing anything, read the eligibility evaluation path, the guard model and guard runner, the customs pack/requirements, and the type-request flow in the current directory, and follow the conventions and package layout you find there. Dependency E0a is already in place; build on its guard-without-I/O evaluation entry point rather than introducing a new one.

## Scope

- Run guards without performing any I/O, under a per-evaluation cost limit that is passed in by the caller (a budget in abstract cost units). When the accumulated guard cost exceeds the limit, stop evaluation immediately, record a refusal through the existing refusal/decision mechanism, and return without side effects.
- Move the customs requirement for economic activity and for import-or-export intent out of the type-request layer and into the customs pack, so the pack itself decides those requirements.
- Preserve the existing decision reasons, rule id, and rule edition exactly as they are today; do not rename, renumber, or reword them.
- Keep the evaluation deterministic and free of database, network, filesystem, or clock access inside guards.

## What to build on

Build directly on the E0a guard evaluation API, the existing customs pack, and the existing type-request persistence path. Reuse existing decision/refusal types, reason constants, and rule id/edition values; do not duplicate or shadow them. Add the cost limit as an explicit parameter (or option) on the evaluation call, with the existing guards each reporting a cost.

## Out of scope

- Moving numeric thresholds into CEL or otherwise changing how thresholds are expressed.
- Changing trading permissions or permission checks.
- Any guard I/O of any kind.
- Schema or migration changes.

## Tests — every Given/When/Then case must exist as a test

1. **Neutral-before, intent-after customs check.** Given an economically active applicant with neither import nor export intent, when eligibility is checked, then the first check refuses on customs eligibility; when export intent is then set and eligibility is checked again, then the check allows the type request. Assert the preserved decision reason, rule id, and edition on the refusal.
2. **Cost-limit overrun.** Given a guard whose cost exceeds a test budget of 10 units, when a type request runs it, then evaluation stops at the limit, the refusal is recorded with the preserved reason/rule id/edition, and no request row is saved. Use the test database and assert the absence of any persisted request afterwards.

Cover the cost-limit boundary (exactly at the limit versus one unit over) and confirm guards perform no I/O under the test configuration.

## Done criteria

- `gofmt -l .` reports nothing.
- `go vet ./...` is clean.
- `golangci-lint run` is clean, with no added `//nolint` directives.
- `go test -race ./...` passes, including the tests that use the test database; no `t.Skip` anywhere in new or touched tests.
- Coverage is at least 85% for each touched package and at least 90% for any new package.
- No existing migration file is edited, and no new migration is added.
- Decision reasons, rule id, and edition are unchanged.

## Shell rules

- Run all commands from the current directory; do not `cd` outside it.
- Do not create branches, worktrees, tags, or commits on another branch; leave the work uncommitted in the current worktree unless the repository tooling already commits for you.
- Do not write to paths outside the current directory, including temporary scripts or config files.
- Prefer repository-provided make targets or documented test commands if present; otherwise use `go` and `golangci-lint` directly.

## Finish summary

When done, reply with a short summary: what you changed and where, how the cost limit and customs requirements now work, the preserved reason/rule id/edition values you confirmed, the commands you ran with their results, coverage per touched/new package, and the names of the two Given/When/Then tests.