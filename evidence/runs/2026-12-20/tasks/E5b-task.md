# Tirion task: E5b — Clear and hand over the dossier

## Workspace rules

- Work only in your current directory (the item worktree). Treat it as the repository root for every command.
- Never create a git worktree, never create or switch branches, never commit to a branch, and never write any file outside the current directory.
- Run all commands from the current directory.

## Spec and doc files

No spec or doc markdown files exist in this worktree. The authoritative requirements for this item are the description and Given/When/Then cases reproduced below, combined with the existing code and migrations already in the repository. Explore the repository to find the existing dossier, transfer, office-scoping, supervisor-role, case, return-posting, and evidence-reference code, and build on the conventions already established there.

## Requirements (authoritative text)

Block conflicting work during transfer. Check open cases and unposted returns before a supervisor in the sending office can authorise handover. Give the receiving office scoped access to the dossier and its evidence on handover. Outside scope are physical records and final acceptance.

Given/When/Then cases:

1. Given 1 open case or 1 unposted return, when office A tries to approve, then the transfer stays pending and B cannot read the dossier.
2. Given both checks clear, when an independent supervisor in A approves, then status becomes Transferred and B sees 1 acceptance task with the evidence references.

## Task scope

Implement the *clear and hand over* step of a dossier transfer:

- **Pre-handover clearance checks.** Before a transfer can be authorised, evaluate two blockers for the dossier being transferred:
  - open cases on the dossier;
  - unposted returns on the dossier.
  A single open case *or* a single unposted return blocks authorisation. Both checks are evaluated in the same transaction that decides the approval, so the result cannot be invalidated by a concurrent write between the check and the state transition.
- **Authorisation.** Only a supervisor in the *sending* office (office A) may authorise handover, and the approver must be independent of whoever requested/created the transfer. Reject self-approval. Reject non-supervisors, and reject supervisors from any office other than the sending office, including the receiving office.
- **Blocked outcome.** When a blocker exists, approval fails with a domain error, the transfer remains in its pending state (no partial state change, no task creation, no access granted), and the receiving office (office B) still cannot read the dossier or its evidence through any scoped read path. Make the error identify which blocker(s) fired so a caller can render it.
- **Cleared outcome.** When both checks clear and an independent supervisor in the sending office approves, the transfer transitions to `Transferred` atomically together with handover effects: office B gains scoped access to the dossier and to its evidence references, and exactly one acceptance task is created for office B carrying the dossier's evidence references. Re-approving an already-`Transferred` transfer must be rejected (idempotent-safe: no second task, no duplicate access grant).
- **Access derivation.** Receiving-office read access to the dossier and its evidence must be derived from the transferred state (e.g. an office-scoped grant recorded at handover), not from an ad-hoc flag; before `Transferred`, B's scoped reads on the dossier and its evidence must be denied.
- **Evidence references.** The acceptance task must carry the dossier's evidence references as they are at handover time. If the dossier has no evidence references, the task is still created with an empty set — do not fail.

## What to build on

- Reuse the existing transfer entity/state machine and its pending state introduced by the earlier transfer work (dependency E5a); extend it rather than inventing a parallel model.
- Reuse the existing office-scoped access control on dossier and evidence reads; wire the receiving office into that mechanism instead of adding a new bypass.
- Reuse the existing case and return-posting models and their existing query helpers for the clearance checks (dependency E3b); if you need new repository queries, add them following the existing repository patterns.
- Follow existing patterns for domain errors, transaction handling, migrations, and HTTP/service wiring. Any new schema must be added via a **new** migration file — do not edit existing migrations.

## Out of scope

- Physical records movement or custody tracking.
- Final acceptance (the receiving office's work on the acceptance task): creating the task is in scope; completing/rejecting it is not.
- Changing the transfer request/creation flow beyond what the approval step needs.
- Any new authentication mechanism or role system.

## Tests — every Given/When/Then case must exist as a test

Write tests covering, at minimum:

1. **Blocked by one open case.** Given one open case on the dossier and no unposted returns, when a supervisor in office A approves the pending transfer, then approval fails with the blocker error, the transfer status is still pending, and office B's scoped dossier read is denied.
2. **Blocked by one unposted return.** Given one unposted return and no open cases, when a supervisor in office A approves, then approval fails, the transfer stays pending, and office B cannot read the dossier.
3. **Blocked by both.** Given both an open case and an unposted return, then approval fails and the error reports both blockers.
4. **Cleared, independent supervisor approves.** Given no open cases and no unposted returns, when an independent supervisor in office A approves, then the transfer status is `Transferred`, office B has scoped read access to the dossier and its evidence, and exactly one acceptance task exists for office B containing the dossier's evidence references.
5. **Not independent.** Given a cleared transfer, when the supervisor who requested/created the transfer tries to approve, then approval is rejected and the transfer stays pending.
6. **Wrong office / not a supervisor.** Given a cleared transfer, when a supervisor in office B (or a non-supervisor in office A) tries to approve, then approval is rejected and the transfer stays pending.
7. **Repeat approval.** Given an already-`Transferred` transfer, when approval is attempted again, then it is rejected and there is still exactly one acceptance task.
8. **Clearance flips after a blocked attempt.** Given a blocked attempt, when the open case is closed (or the return is posted) and an independent supervisor in office A then approves, then the transfer becomes `Transferred` and the acceptance task is created exactly once.
9. **No evidence references.** Given a cleared dossier with no evidence references, approval succeeds and the acceptance task is created with an empty evidence-reference set.
10. **Access boundary.** Before transfer, office B's scoped dossier and evidence reads are denied; after `Transferred`, they succeed; an unrelated office C remains denied.
11. **Concurrency.** Two concurrent approvals of the same pending transfer result in exactly one success and exactly one acceptance task.

Run the tests against the repository's test database (follow the existing test harness conventions for setup/teardown). Do not use `t.Skip` and do not add `//nolint` directives anywhere.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with the repository configuration, with no new `//nolint` directives.
- `go test -race ./...` passes against the test database.
- Test coverage of at least 85% per touched package, and at least 90% for any new package introduced.
- No existing migration file is modified; any schema change is a new migration.
- No `t.Skip` and no `//nolint`.
- Only files inside the current directory were created or modified.

## Shell rules

- Run every command from the current directory; never `cd` outside it.
- Do not run any command that creates, deletes, or switches git worktrees or branches (`git worktree`, `git checkout -b`, `git switch -c`, `git branch`, `git push`).
- Do not install tooling or modify files outside the current directory.
- Do not run destructive database commands; use only the test database configured by the repository harness.

## Finish summary

When done, reply with a short summary listing: the files you added or changed (including any new migration), the domain rules you implemented for the clearance checks and handover, the test file(s) and which of the 11 cases above each covers, and the results of gofmt, go vet, golangci-lint, and `go test -race` with coverage numbers.