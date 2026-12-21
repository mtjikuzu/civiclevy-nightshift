# Tirion Task — E2l: Record mutation context centrally

You are working in the crew-created worktree, which is your current directory. Work only inside your current directory. Do not create git worktrees or branches, and do not write, move, or delete anything outside your current directory.

## Read first

No spec or doc markdown files were found in this worktree, so there is nothing to read from a spec/doc list. Before writing code, inspect the repository in your current directory to locate:

- the shared/common audit writer used by protected mutations (the component introduced by the E2b work this item depends on),
- the identity/actor context plumbing from E1a (service identities, authenticated actors),
- the transaction helper(s) protected mutations use to write their change and their audit record in one unit of work,
- existing audit tests and the test-database helpers used by this repository.

Do not invent new top-level layout; extend the packages that already own these responsibilities.

## Scope

Extend the common audit writer so that every protected before/after pair or version reference is written together with a mutation context record containing:

- actor (preserving service/system identities, not collapsing them into a generic user),
- role,
- channel,
- IP address or device fingerprint (one of the two, whichever the request carries),
- timestamp,
- reason.

Requirements:

1. **Central binding**: the writer itself attaches the context to each protected before/after pair or version reference it emits. Callers should not have to hand-thread each field individually; supply the context once per mutation and let the writer stamp every pair/reference in that mutation.
2. **Exactly the changed fields**: one approved change of N fields produces exactly N before/after pairs, each carrying the same resolved actor context and reason. No extra pairs, no missing pairs, no duplicates for the same field.
3. **Service identities preserved**: an actor that is a service identity remains identifiable as that service in the recorded context (its identity is stored as-is, not coerced into a human actor shape or blanked).
4. **Transaction rollback**: audit records are written in the same transaction as the protected change. If the commit fails, rereading the history yields zero records claiming the change took effect. No "pending", "attempted", or after-the-fact compensating records that assert effect.
5. **Reason required where the existing audit write requires it**: the reason resolves to the same value on all pairs of one mutation.

## Out of scope

- Logging raw protected values anywhere (log lines, error messages, audit payloads beyond the existing before/after or version-reference representation).
- Collecting unrelated device information beyond the IP-or-device-fingerprint field named above.
- New protected resources, new approval flows, or changes to what counts as a protected mutation.
- Editing existing migrations.

## Tests — every Given/When/Then case must exist as a test

Write these as real tests against the test database:

- **Given** 1 approved change of 3 fields, **when** audited, **then** the actor context (actor, role, channel, IP or device fingerprint, timestamp) and reason resolve to exactly those 3 before and after pairs — assert pair count equals 3, assert the field identities and before/after values match, and assert every pair carries the identical resolved actor context and reason.
- **Given** 1 failed commit, **when** the history is reread, **then** 0 records claim that the change took effect — force the transaction to fail (e.g. a failure injected before commit or a constraint violation at commit time), then query history and assert the record count for that mutation is zero.

Also cover, as tests:

- A service identity actor is recorded and readable back as that service identity.
- IP-only and device-fingerprint-only contexts both round-trip correctly.
- Rollback leaves no partial audit rows even when several before/after pairs were staged.

## Done criteria

- `gofmt` clean on everything you touched.
- `go vet ./...` passes.
- `golangci-lint run` passes with the repository's configured linters.
- Race tests pass against the test database (`go test -race` with the test DB enabled as the repository's existing tests do). If the repository documents an env var or Make target for the test database, use it; do not disable the database-backed tests.
- Coverage: at least 85% per package for every package you modified, and at least 90% for any new package you add. Report the numbers you measured.
- No edited migration files.
- No `//nolint` directives added, and no `t.Skip` added to make tests pass. If an existing test is genuinely environment-gated, leave it alone; do not add new skips.

## Shell rules

- Run everything from your current directory; do not `cd` outside it.
- Prefer `go test ./...` scoped to affected packages while iterating, then the full race run at the end.
- Do not run destructive git commands (no `reset --hard`, no `checkout -- .`, no branch or worktree operations). Reading `git status`/`git diff` is fine.
- Do not fetch dependencies from the network unless the repository's existing build already requires it.

## Finish summary

Reply with: the packages and functions you changed, how the context is bound in the common audit writer and why callers cannot bypass it, how rollback is guaranteed, the test names covering each Given/When/Then case, and the measured gofmt / vet / golangci-lint / race / coverage results.