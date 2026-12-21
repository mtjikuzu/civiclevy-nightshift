# Tirion Task — E2b: Show reviewers the proposed field changes

## 0. Where you are

Your current directory is the crew-created worktree for this backlog item. Treat it as the repository root.

- Work **only** inside the current directory. Do not create git worktrees, do not create branches, do not check out other refs, do not `git push`, `git reset --hard`, `git rebase`, or amend commits.
- Never write files outside the current directory (tool-managed temp dirs used by `go test` are fine).
- Everything you produce is a change in this working tree, ready for review.

## 1. Reading list

No spec or doc markdown files exist in this worktree for this item. Do **not** invent spec paths. Instead:

- Read the repository's own conventions before writing code: the package layout, the migration directory and its highest existing migration number, the existing test harness for database-backed tests, the existing checker/request and profile history code, and the existing key/secret handling used for protected data.
- Derive requirements from the backlog item below plus the existing conventions you find. Where the item leaves a choice open, pick the smallest design consistent with the existing code and state the choice in your finish summary.

## 2. Task scope

Backlog item **E2b: Show reviewers the proposed field changes**.

Dependencies: E2a (the proposal/revision capture path) is already in the tree. Build on it.

You are implementing:

1. **Immutable per-revision change records.** Persist, for each proposed revision, the *before* and *after* value of every field that actually changed, keyed by `(proposal/request identity, from_revision, to_revision, field_path)`. A change set is a snapshot: values are captured at proposal time and stored with the change record, never recomputed by diffing live profile state at read time.
2. **Protected storage of the values.** Before/after values are protected data. Store them so that they are not readable from ordinary application logs or from the plain request/audit tables — use the repository's existing protection mechanism (encryption at rest with the existing key handling, or the existing protected-value facility). Never write protected values into logs, log fields, error messages, metric labels, event payloads, or test-failure output. Redact them in any `%v`/`%+v`/`%q` formatting of the structs that hold them.
3. **Revision-scoped, evidence-linked read path.** Return the proposed differences for a request/revision pair to a checker, with:
   - exactly one `{field_path, before, after}` entry per changed field (unchanged fields are **not** returned; a request touching 3 of 60 fields returns exactly 3 pairs),
   - deterministic ordering (by `field_path`),
   - the evidence references associated with each change (reference identifiers/pointers, not copies of evidence content), filtered to what the caller may see,
   - the revision pair the differences belong to.
4. **Scoped access control.** Only a checker whose scope covers the affected fields/region receives those differences; differences outside a caller's scope are omitted entirely (not returned as redacted placeholders) and their existence is not leaked through counts, ordering, or error text. Unauthorized callers get the same response as for a nonexistent proposal.
5. **Link to profile history on approval.** When a proposal spanning revisions 4→5 is approved, the profile history entry produced by that approval references the exact stored change set for that revision pair, so an auditor can later read those differences. Approving or applying a later revision (e.g. 6, which replaces the address field) must not mutate, supersede, or delete the stored change set or the history link for revision 5.
6. **Schema.** Add new migration(s) using the next free migration number, following the existing migration style (naming, direction, transactional form). Each revision-pair change set is unique and immutable; enforce that with constraints, and make the read path refuse to write.

Keep the read API minimal and consistent with the existing request/review endpoints and handlers already in the tree.

## 3. What to build on

- The existing E2a proposal/request creation flow and its notion of `from_revision` / `to_revision` and field paths.
- The existing profile revision and profile history storage; approval flows must append history, not rewrite it.
- The existing authorization/scope model for checkers; reuse it rather than introducing a parallel one.
- The existing evidence model and its identifiers, so changes carry references to evidence rather than duplicating it.
- The existing protected-value/key management facility and the existing logging helpers; do not add a second logging or crypto stack.
- The existing test harness for database-backed tests so your tests run with the race detector against the test database.

## 4. Out of scope

- Staff/user-facing screens, UI, or any front-end work.
- Copying or emitting protected values into logs, events, traces, or metrics.
- Recomputing diffs from current profile state.
- Changes to unrelated revision, approval, or scope behaviour beyond what this item needs.
- Backfilling change records for revisions created before this change.

## 5. Required tests

Every Given/When/Then case below must exist as an automated test, plus the supporting cases listed after them. All database tests use the repository's existing test database setup and must pass under `-race`.

**Case 1 — only changed fields are shown, with evidence**
- *Given* a profile whose request proposes 3 changes among 60 fields,
- *When* a checker with sufficient scope opens the request,
- *Then* the review contains exactly 3 before/after pairs, ordered by field path, and the linked evidence references for those fields; no unchanged field appears.

**Case 2 — historical differences survive later revisions**
- *Given* an approval from revision 4 to revision 5, with the stored change set linked to the resulting profile history,
- *When* revision 6 later replaces the address field,
- *Then* an auditor can still read the unchanged differences for revision 5 exactly as they were at approval, and the revision-5 history link still resolves to that change set.

**Supporting tests to add**
- Round-trip persistence: after/ before values saved for a revision pair are read back identical, including empty-to-value and value-to-empty transitions.
- Idempotency/uniqueness: proposing the same revision pair twice does not create duplicate change records and does not overwrite the first captured set.
- Immutability: an update/delete attempt on a stored change record fails; applying revision 6 leaves revision 5 rows byte-identical.
- Scope filtering: a checker scoped to a subset of fields receives only in-scope differences and cannot infer out-of-scope counts (test both a partial-scope checker and a fully out-of-scope checker); a checker with no scope gets the same not-found response as for an unknown proposal.
- Evidence linkage: each returned change carries the evidence references recorded for it; evidence the caller may not see is not returned.
- Protected-value hygiene: capture a log/error path that formats the change structs and assert no protected value appears in the output.
- Approval linkage: approving creates a profile history entry that references the correct change set; a second approval of a different revision pair does not disturb the first link.
- Zero-change proposal: a request with no field changes returns an empty change list rather than an error.

## 6. Done criteria

All of the following must hold before you finish:

- `gofmt -l .` reports nothing (run it over your changed Go files at minimum; the repo-wide check must be clean).
- `go vet ./...` passes.
- `golangci-lint run` passes with no new findings. Do **not** add `//nolint` directives; fix the underlying issue.
- `go test -race -count=1 ./...` passes with the test database configured exactly as the repository's test setup expects. No test may be skipped with `t.Skip`; no test may be disabled or commented out.
- Package coverage: at least **85%** for every package you touched, and at least **90%** for any new package you create. Measure with `go test -coverprofile` the way the repository already does, and report the numbers for the touched/new packages.
- Migrations: **no edits to existing migration files**. Add new migration file(s) at the next free number following the existing naming and direction conventions. Running migrations from scratch and from the previous state both succeed.
- No `nolint`, no `t.Skip`, no `TODO`/`FIXME` left behind that suppresses a required behaviour, no commented-out code.
- Protected values never appear in logs, error strings, or test output; redaction is applied where the structs are formatted.
- The working tree contains only files needed for this item; no stray scratch files, no generated artifacts committed outside the repo's normal ignore rules.

## 7. Shell rules

- Run every command from the current directory (the worktree root). Do not `cd` outside it.
- Do not create git worktrees or branches, and do not touch git state other than reading (`git status`, `git diff`) and the commits you are asked to leave alone. No `git push`, `git reset --hard`, `git clean -fd`, `git stash drop`, or history rewriting.
- Do not install global tooling, do not upgrade dependencies, and do not add a dependency if the existing code already provides the facility — say so in the summary if you believe one is genuinely missing.
- Run one logical command at a time and check its output before continuing. If a tool is unavailable in the environment, report it in the finish summary rather than working around it or skipping the corresponding criterion.
- Prefer re-running a failing command after a fix over guessing; if tests fail because the test database is unavailable, stop and report the exact command and error instead of skipping tests.
- After migrations and code changes, re-run `git status` and confirm only intended files are present.

## 8. Finish summary

Reply with a short summary (no need to paste full logs) covering:

1. What you implemented, and the storage/read design chosen for protected before/after values and evidence references.
2. New migration(s) added and what they enforce.
3. How each of the two Given/When/Then cases is covered by tests, plus the supporting tests you added.
4. Commands run and their results: `gofmt`, `go vet`, `golangci-lint`, `go test -race` with the test database, and coverage numbers for each touched/new package.
5. Any decision you had to make where the item was silent, and any remaining risk or follow-up.