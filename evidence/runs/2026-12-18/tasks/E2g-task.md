# Tirion task — E2g: Queue follow-up work for approved edits

You are working inside the worktree the crew already created for this item. Your current directory **is** the worktree: work only in it, never create a git worktree or a branch, and never write outside it.

## Spec and docs to read first

No spec or doc markdown files were found in this worktree, so there is nothing to read from `docs/` or `spec/`. Treat this prompt as the authoritative statement of the task, and orient yourself in the codebase by reading the existing code that implements:

- company profile edits/amendments and their review + approval flow (from E2e),
- the approval transaction that commits reviewed amendments,
- the pack rules that map profile fields/sectors to follow-up obligations,
- the outbound request/queue types consumed by Filing and by the certificate and sector-transfer subsystems.

## Task scope

Let a reviewed **financial year end** on a company profile be approved, and make the approval transaction queue the follow-up work implied by the approved differences:

1. **Year-end change** — when the approved amendment moves the financial year end, queue a year-end change request for Filing. When the old and new year ends differ, the request must carry both dates (previous year end and new year end) so the transitional period can be handled.
2. **Strategic sector transfer** — when the approved amendment moves the company into a designated large-taxpayer sector (as determined by pack rules, not by hard-coded sector lists), queue exactly one transfer request.
3. **Certificate replacement** — when the approved amendment changes printed address details (or otherwise changes a field that pack rules mark as appearing on the certificate), queue exactly one certificate replacement request.
4. **Pack-rule driven** — identify affected fields and affected sectors through the pack rules abstraction, so that new packs/rules extend behaviour without changing the approval logic.
5. **All-or-nothing with the amendment** — the queued requests are written in the same transaction as the approval. A rejected or failed amendment leaves no queued request behind; a rejected amendment leaves none.
6. **Idempotent on replay** — replaying the approval (retry, redelivery or duplicate call for the same amendment) must not create duplicate requests: after replay there is exactly one year-end change, exactly one transfer request and exactly one certificate replacement request for that amendment. Use a deterministic key derived from the amendment and the request kind (or a unique constraint) so replays converge rather than duplicate.

## What to build on

- Reuse the existing E2e amendment/review model and its approval entry point; do not invent a second approval path.
- Reuse the existing pack-rule representation; extend it with the rule information needed to identify affected fields and designated large-taxpayer sectors, rather than branching on sector names inside the approval code.
- Reuse the existing outbound request/queue abstractions for Filing, sector transfers and certificate replacement; extend them with the fields required above (notably previous and new year end on the year-end change).
- If new persistence is needed, add a new forward migration and a matching down migration. Do not edit or retro-fit any existing migration file.
- Keep the approval transaction boundary explicit: the amendment status change and every queued request are committed together or not at all.

## Out of scope

Do not implement, and do not partially implement:

- changing **filing periods** (period start/end, accounting reference period manipulation),
- **moving offices** (office address transfers),
- **signing certificates** (issuing, signing or ordering certificates; this item only *queues* a replacement request).

Do not build notification/email delivery, UI, or any external HTTP client calls to Filing — queueing is the deliverable.

## Tests — every Given/When/Then case

Write these as executable tests against the real PostgreSQL test database, and add unit tests for the pack rules and for the request-key derivation:

1. **Year end 28 February → 31 December queues the transitional year-end change.**
   - Given a company profile whose financial year end is 28 February and an approved amendment moving it to 31 December,
   - When the approval commits,
   - Then Filing has received exactly 1 year-end change request, and that request carries both the previous date (28 February) and the new date (31 December) for the transitional period.

2. **Move into a designated large-taxpayer sector plus a new printed address queues a transfer and a certificate replacement.**
   - Given an approved amendment that moves the company into a designated large-taxpayer sector (per pack rules) and changes a printed address field,
   - When the approval is replayed (the same amendment is approved a second time),
   - Then exactly 1 sector transfer request and exactly 1 certificate replacement request exist for that amendment — no duplicates from the replay.

3. **Rejection queues nothing.**
   - Given the same 2 edits (sector move into a large-taxpayer sector, new printed address),
   - When the amendment is rejected,
   - Then neither a transfer request nor a certificate replacement request exists.

Add a companion case covering the year-end change under replay (still exactly 1) and a case proving that a pack rule that designates no large-taxpayer sector and no certificate-affecting field queues no transfer/certificate requests.

## Done criteria

- `gofmt -l` over changed Go files produces no output (run `gofmt -w` on your files).
- `go vet ./...` is clean.
- `golangci-lint run` is clean — no `nolint` directives added to silence findings; fix the code instead.
- `go test -race ./...` passes, including tests that use the test database. Tests must not be skipped and must not be gated behind build tags or environment checks that quietly turn them off in this environment; use `t.Skip` nowhere (the rule is: no `t.Skip` in the code you add or touch).
- Statement coverage is at least **85% for every package you modify** and at least **90% for any package you create**.
- No existing migration file is edited; any new migration has a working down migration.
- No `nolint`, no `t.Skip`, no commented-out test bodies, no `time.Sleep`-based synchronisation in tests.

## Shell rules

- Run commands from the current directory only; do not `cd` outside the worktree.
- Do not run `git worktree`, `git checkout -b`, `git switch -c`, or any branch-creating or branch-switching command; do not create tags, remotes, or push.
- Do not export secrets or echo environment variables; if the test database connection is supplied via environment, read it via the repo's existing test helper rather than hard-coding a DSN.
- Keep commands non-interactive (no editors, no pagers, no `git add -p`); prefer `-count=1` when re-running tests.
- Do not delete or rewrite files outside the packages you are changing, and do not modify unrelated migrations, fixtures or generated files.

## Finish with a short summary

Report, in a few lines: the packages/files you changed, the pack-rule and queue abstractions you extended, the new migration (up/down) if any, and the results of `gofmt`, `go vet`, `golangci-lint`, the race test run, and per-package coverage for the packages you touched. Flag anything you deliberately left out because it fell under out-of-scope.