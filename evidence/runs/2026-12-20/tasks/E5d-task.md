# Tirion task: E5d — Check relocation against district boundaries

## Orientation

You are working in the crew-provided worktree. It is your current directory and the only place you may write. Do not create git worktrees or branches, do not `git push`, and do not write, move, or delete anything outside the current directory (including `/tmp`, `$HOME`, or sibling directories).

There are no spec or doc markdown files in this worktree for this item, so do not invent or reference any. Ground yourself in the existing code instead:

1. Read `go.mod` to confirm the module path, Go version, and the test/lint tooling the repo expects.
2. Find the district, authority, headquarters, taxpayer-request, and business-register packages and their tests (grep for district, pack polygon, boundary, authority promotion/demotion, transfer request, business register, supervisor, verified). Read the interfaces and invariants carefully before changing anything.
3. Locate the work delivered for dependency **E5a** (point-in-pack-polygon checking plus the business-register alternative) and read its exported API, its tests, and how callers use it. Reuse it; do not reimplement polygon math or register lookup.
4. Read any existing make targets, lint config (`.golangci.yml` or equivalent), and the test-database wiring used by integration tests so you run them the same way CI does.

If something in the repo contradicts this prompt, prefer the repo's existing conventions and note the conflict in your finish summary.

## Task scope

Relocate the taxpayer transfer-request check so that a requested destination is validated against district boundaries using the E5a pack polygon check, while keeping the business register as a valid alternative confirmation path.

Specifically:

1. **Pack polygon check for taxpayer requests.** When an owner requests a transfer of a headquarters (or equivalent placed entity) to a destination, decide whether the destination lies inside the requested district's pack polygon. Confirm the destination through the existing E5a API rather than new geometry code.
2. **Retain the business register alternative.** A destination that is not inside the polygon is still acceptable when the business register confirms it belongs to the destination district. Keep the register path working as it does today and make sure both confirmation paths produce the same resulting state.
3. **Require a verified destination for authority promotions and demotions.** Any authority-driven promotion or demotion that implies a relocation must only proceed when the destination has been verified — by polygon or by register confirmation. An unverified destination must not create a case or change the authority's district.
4. **Present the case to the losing supervisor.** When a relocation is accepted, the supervisor of the district being left (the "losing" supervisor) must be shown the case. Make the case visible to that supervisor through the same mechanism other supervisor-visible cases use; do not invent a new notification channel if one already exists.
5. **No case on failed verification.** If the destination fails both the polygon check and the register confirmation, submission must be rejected and no case (and no state change) may be created.

Keep the change additive and consistent with the existing layering: domain/service logic for the decision, repository/storage only as needed, and handlers or wiring updated to call the new check. Follow the error and validation conventions already in the repo.

## What to build on

- The E5a point-in-polygon and business-register confirmation API, unchanged in behavior.
- Existing district and pack-geometry storage and retrieval code.
- Existing taxpayer transfer-request domain model, its statuses/verification flags, and its repository.
- Existing authority promotion/demotion flow and the supervisor visibility mechanism used for other cases.
- Existing test helpers, fixtures, and the integration-test database setup.

## Out of scope

- Map rendering, geometry visualisation, or any UI/map output.
- Changing district policy: how districts are defined, where polygons come from, cross-district rules, thresholds, or the set of districts.
- Reworking the E5a polygon or register implementations.
- New notification channels, messaging infrastructure, or unrelated refactors.
- Editing any existing migration file. If schema change is genuinely required, add a new forward migration following the repo's convention; do not modify committed ones.

## Tests: every Given/When/Then case

Write an automated test for each case below, using the repo's test style (table-driven where it fits, integration tests against the test database where persistence is involved).

- **Given** a headquarters moving from district A to a point inside district B, **when** the owner requests a transfer, **then** A's supervisor sees exactly 1 verified request targeting district B. Assert on what the losing supervisor's view returns: the count is 1, the request is verified, and its destination district is B. Also assert the request is not attributed to B's supervisor as the losing supervisor.
- **Given** a point outside district B with no confirming business register entry, **when** that destination is submitted for district B, **then** no case opens. Assert that submission is rejected with the repo's validation error and that no request, case record, or authority district change exists afterwards.

Add supporting tests for the other required behaviors:

- A point outside the polygon **with** a confirming register entry is accepted and produces the same verified state as the polygon-confirmed path.
- An authority promotion and an authority demotion to a verified destination succeed and present the case to the losing supervisor.
- An authority promotion and an authority demotion to an unverified destination are rejected with no case and no authority change.
- Boundaries/degenerate geometry: a point on the polygon edge behaves per the E5a API's documented semantics — assert whatever E5a defines rather than re-deciding it, and the error path from the polygon check (e.g. unknown district) is surfaced as a validation error, not a panic.

Use the real test database for anything touching persistence; do not substitute mocks for the polygon/register confirmation where an integration test is practical.

## Done criteria

- `gofmt -l .` reports no files (or `gofmt -l` on the packages you touched is empty).
- `go vet ./...` is clean.
- `golangci-lint run` is clean against the repo's config.
- `go test -race ./...` passes with the test database configured the way the repo/CI does it (use the existing env vars or make target). Race-clean means every package you touched, including integration tests.
- Coverage: at least **85% per package** for packages you modified, and at least **90%** for any new package you introduce. Measure with the repo's existing coverage command and report the numbers.
- No existing migration file is edited. Any new migration is additive and follows the repo's naming/ordering.
- No `//nolint` directives added, and no `t.Skip` / skipped tests added to make things pass. If you believe one is genuinely required, stop and explain it in the finish summary instead of adding it.
- No writes outside the current directory; no new worktrees or branches.
- Out-of-scope items are untouched (no map rendering, no district policy changes).

## Shell rules

- Run all commands from the current directory; never `cd` outside it.
- Never run `git worktree`, `git branch`, `git checkout -b`, `git push`, `git reset --hard`, or history-rewriting commands.
- Prefer the repo's existing make targets and scripts over ad-hoc commands; if you must run `go test` directly, mirror the flags the make target uses (especially test-database env vars).
- Do not install global tooling or fetch new dependencies beyond what `go.mod` already provides; if a new dependency seems needed, stop and note it in the summary.
- Do not delete or overwrite unrelated files, and do not touch anything outside the worktree.

## Finish summary

End with a short summary containing: the files you changed and why; where the relocation check, verification, losing-supervisor visibility, and case-rejection logic live; the tests you added mapped to each Given/When/Then case; the exact commands you ran for gofmt, vet, lint, race tests, and coverage, with the resulting per-package coverage numbers; confirmation that migrations were not edited and no `nolint`/`t.Skip` was added; and any open questions or repo/prompt conflicts you found.