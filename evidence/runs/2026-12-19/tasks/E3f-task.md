# Task E3f — Require clearance on every suspension route

You are working in the item worktree, which is your current directory. Do everything from this directory: do not `cd` outside it, do not create git worktrees or branches, and do not write any file outside it. Leave your changes in the working tree.

## Spec and docs

No spec or doc markdown files exist in this worktree. Do not look for or invent any. The authoritative description is this prompt plus the item text:

- **Item:** E3f — Require clearance on every suspension route
- **Dependencies already landed:** E3e (clearance gates and final decisions), E3b (ready/status routes for requests)
- **Description:** Route approval of a ready request into one pending case. Keep the earlier status tests green by exercising the same final states through clearance. Block every direct suspension shortcut, including aliases, and expose scoped case checks and independent final decisions through the API. Keep revised returns and payments available. Outside scope are ledger mutations.
- **Given/When/Then:**
  1. Given 1 unfiled prerequisite, when the supervisor approves through either status route, then no suspension occurs and the request waits.
  2. Given all prerequisites filed, when the supervisor initiates clearance, then 1 pending case locks that account and only a different authorised checker can suspend it after all 3 gates pass.

## What to build

### 1. Approval routes through clearance, never directly to suspension

Approval of a ready request must no longer set the account to suspended anywhere in the handler, service, or repository layers. Instead:

- Approval opens or advances **exactly one** pending case for the request (idempotent: re-approving the same request must not create a second case).
- Opening the pending case locks the account against other suspension paths, while never producing a suspended state on its own.
- The suspension transition happens **only** through the clearance final-decision path, and only when all three gates are recorded as passed.
- The request reaches the suspended state only via that path. Every other route that used to produce a suspended account must now end in a non-suspended waiting state.

### 2. Prerequisite gating

A missing prerequisite (any of the request's required prerequisites not filed) must leave the request **waiting**: approval succeeds as an accepted transition, returns the waiting/pending-clearance view, and produces no suspension and no case that can reach suspension. Nothing is silently dropped, and the request remains retryable once the prerequisite is filed.

### 3. Block every direct suspension shortcut, including aliases

Audit every route, alias, legacy endpoint, bulk operation, admin override, and internal service call that can set the suspended status or otherwise bypass clearance. Each must be rejected through the normal error path (a 4xx/domain error surfaced consistently by the API), must not mutate state, and must not partially commit. The blocking must live below the HTTP layer as well as at it, so a direct service or repository call cannot shortcut clearance. Aliases must not be reachable through alternate HTTP verbs, alternate path spellings, trailing-slash variants, or query/parameter flags.

### 4. Scoped case checks and independent final decisions through the API

Expose over the API:

- A **scoped case check** that returns the case state, which gates have passed, which are outstanding, and whether suspension is permitted, filtered by the caller's scope (account/tenant and role + permission). Out-of-scope or unauthorised callers see a not-found/forbidden result consistent with the rest of the API and learn nothing about the case.
- **Independent final decisions per gate** — three separate decision endpoints/actions, each recording one gate's pass/fail outcome independently and idempotently. Recording one gate must not record or imply any other gate.
- The **final suspension decision** must be performed by a **different, authorised checker** than the initiator/approver. A same-actor attempt, an unprivileged actor, or an actor outside the case scope is rejected without side effects. Suspension is only reachable after all three gates are recorded as passed; if any gate is missing or failed, the decision is rejected and the account remains unsuspended.

### 5. Preserve behaviour

- Revised returns and payments remain available and unchanged in behaviour for accounts that are not suspended, and their existing tests must stay green.
- The earlier status tests must stay green **unchanged in intent**: where they assert a final suspended state, reach it through the clearance path (pending case → three gates → different authorised checker), not through a status shortcut. Do not weaken assertions to make them pass.

## What to build on

Build on the existing clearance/case machinery from E3e and the request status routes and ready-request flow from E3b, and on the repository's existing transaction, authorisation, and error-mapping helpers. Reuse existing domain errors and HTTP error mapping rather than introducing parallel types.

If you find that the existing schema cannot express this (for example, the case/gate records or the actor-identity linkage is missing), **stop and report it in your finish summary** instead of editing migrations.

## Out of scope

- Ledger mutations of any kind (no journal, posting, or balance changes).
- Changing payment or revised-return business rules.
- Editing existing migrations.
- New third-party dependencies.
- Reworking unrelated status transitions that do not produce a suspension.

## Tests

Write the following as real, deterministic tests that run against the repository's test database (no skipping when the database is absent).

Required cases derived from the item:

1. **Unfiled prerequisite via the first status route:** given one unfiled prerequisite, when the supervisor approves through the first status route, then no account is suspended, the request is left waiting, and no case is left in a state that can reach suspension.
2. **Unfiled prerequisite via the alias status route:** the same as (1) through the alias route — identical observable outcome.
3. **All prerequisites filed, clearance initiated:** when the supervisor initiates clearance, exactly one pending case exists for the request, the account is locked by that case, and the account is not yet suspended. A second initiation creates no second case.
4. **Three gates required:** after all three gates are independently recorded as passed, the account is still not suspended until the final decision; with any one gate missing or failed, the final decision is rejected and the account stays unsuspended.
5. **Different authorised checker:** an authorised checker who is not the initiator can record the final decision and suspend the account; the initiator, an unprivileged user, and an out-of-scope user are each rejected with no side effects.
6. **Scoped case check:** an in-scope authorised caller sees case state, per-gate status, and suspension eligibility; an out-of-scope caller gets the API's forbidden/not-found response and no case data.
7. **Shortcut blocking:** for every direct suspension route, alias, HTTP verb variant, trailing-slash variant, and parameter flag found in the audit, the request is rejected and no account is suspended and no case is altered. Add a table-driven test enumerating these entry points.
8. **Service/repository layer guard:** calling the non-HTTP suspension path directly without a completed clearance is rejected.
9. **Returns and payments still work:** existing revised-return and payment tests pass unchanged; add coverage if the touched code paths are new.
10. **Earlier status tests:** they remain green and now reach suspended states through clearance. Do not delete or weaken an existing assertion.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` is clean.
- `golangci-lint run` is clean. Do not add `//nolint` directives; fix the finding.
- `go build ./...` succeeds.
- `go test -race ./...` passes with the test database configured via the repository's existing environment variables/test harness. Do not use `t.Skip` anywhere, including for missing database or environment.
- Coverage: **at least 85% per package** touched, and **at least 90%** for any new package.
- No migration files are edited, added, or deleted.
- No new dependencies in `go.mod`/`go.sum`.
- No changes outside the current directory.

## Shell rules

- Run every command from the repository root (your current directory).
- Never create git worktrees or branches; never `git checkout` another branch or `git reset --hard`.
- Use only the tools and modules already present; do not install linters, tools, or dependencies.
- Start the test database with the repository's existing harness/Make target only; do not spin up external services or modify system configuration.
- If a command fails, fix the cause in code; do not disable the check.

## Finish summary

End with a short summary covering: the approval-to-clearance routing change, the list of blocked shortcut entry points (including aliases) found and how each is blocked, the API surface added for scoped case checks and the three independent gate decisions plus final decision, the test evidence for both Given/When/Then cases, the commands you ran with their results, and any item you had to stop and report (including any schema gap) instead of expanding scope.