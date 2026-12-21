# Task: E4i — Notify owners and deliver clearance tasks

You are working in the current directory, which is already your git worktree for this item. Work **only** in this directory. Do **not** create git worktrees or branches, do **not** run `git worktree` / `git checkout -b` / `git switch -c`, and never write files outside the current directory.

## Spec and docs to read

There are no spec or doc markdown files in this worktree. The authoritative requirements for this item are the backlog description and the Given/When/Then cases reproduced below. Before writing code, explore the repository in the current directory to find the existing implementations this item depends on (search for the clearance run, refund/net-balance computation, transactional task dispatcher/outbox, and daily recheck code). If you find any in-repo documentation adjacent to those packages, read it for conventions, but the requirements below are the contract.

## Task scope

1. **Owner notice for outstanding final returns.** When a clearance run finds an unfiled final return, send the owner a single notice, alongside the officer task for that return.
2. **Officer task.** Create one linked task for the return officer per outstanding final return, linked to the owner notice/return so it is traceable. Re-running clearance for the same return must not create duplicates: same owner notice count, same linked officer task.
3. **Route actual-balance and open-case notices through the transactional task dispatcher.** Notices generated because of an actual (non-zero) balance and notices generated because of open cases must go through the existing transactional task dispatcher/outbox, not direct sends, so they are consistent with the transaction that produced them.
4. **`registry.tpn.refund_clearance` to Accounting.** Where a net credit/refund must be cleared, dispatch a task/event of type `registry.tpn.refund_clearance` to Accounting through the same transactional dispatcher, with a stable idempotency key derived from the clearance subject.
5. **Scoped refund acknowledgement for the daily recheck.** Expose an acknowledgement path that the daily recheck can call, scoped to the refund/clearance subject it is rechecking (not a global acknowledgement). Acknowledgement must confirm settlement; until settlement is confirmed, closure of the subject must not proceed.
6. **Retry semantics.** If Accounting is unavailable when the refund clearance is dispatched, the dispatcher must keep the same key and retry it; a subsequent acknowledgement of that event confirms settlement and allows closure to proceed. Do not mint a new key on retry.

## Build on

Build on the existing E4g transactional task dispatcher/outbox (idempotent enqueue, retry with the same key, delivery to named consumers such as Accounting) and the E1d clearance run / balance computation. Reuse their types, dispatch APIs, and idempotency-key conventions rather than introducing parallel mechanisms. Keep the change additive and consistent with the surrounding package structure and error handling.

## Out of scope

- Issuing payments (no payment execution, payout, or bank/Accounting payment instructions).
- Any change to already-committed SQL migrations; add new migrations only if strictly required, never edit existing ones.
- New spec or documentation files.

## Tests — every case must exist as an automated test

1. **Given** 1 unfiled final return, **when** clearance runs twice, **then** the owner receives exactly 1 notice and the return officer gets exactly 1 linked task.
2. **Given** 1 net credit and no open cases or returns, **when** Accounting is unavailable and later acknowledges the refund clearance event, **then** the same key is retried and closure waits for confirmed settlement.
3. Add targeted unit/integration tests for the remaining scope: actual-balance and open-case notices go through the transactional dispatcher (not direct sends); `registry.tpn.refund_clearance` is dispatched to Accounting with a stable key; acknowledgement is scoped so an acknowledgement for one subject cannot confirm another; closure is blocked until settlement is confirmed.

Use the existing test harness and the configured test database. Tests must be deterministic and must not depend on wall-clock sleeps; synchronize with explicit polling/assertions bounded by a deadline.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run` passes with no new findings.
- `go test -race ./...` passes against the test database configured for this repo's integration tests (use the repo's existing env/DB test setup; do not hardcode credentials).
- Coverage: at least 85% for every package you modify. If you introduce any new package, at least 90% for it.
- No edited or reordered existing migrations.
- No `//nolint` directives added and no `t.Skip` added or enabled.
- Idempotency verified by re-running clearance in tests, not by manual inspection.

## Shell rules

- Run all commands from the current directory (the worktree root). Never `cd` above it and never write outside it.
- Do not create branches, tags, worktrees, or remotes; do not push. Commit only if the workflow already expects commits — otherwise leave changes in the working tree.
- Do not install global tooling. If a required linter or tool is missing, report that in the finish summary instead of replacing it with a weaker check.
- Never disable checks (no `-short` skipping of the required tests for the changed packages, no build-tag exclusion of the new tests).

## Finish summary

Report: files created/changed, how each of the two Given/When/Then cases is covered (test names), the idempotency key derivation for the owner notice, officer task, and `registry.tpn.refund_clearance`, the scoped acknowledgement API signature, confirmation that closure gates on confirmed settlement, and the exact results of gofmt, go vet, golangci-lint, race tests, and per-package coverage.