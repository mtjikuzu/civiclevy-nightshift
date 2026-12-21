# Task E0a — Compile pack guards at startup

You are working in the Tirion item worktree, and the current directory **is** that worktree. Work only inside this directory. Do not create git worktrees, branches, or tags, and do not write, copy, or generate files outside this directory.

## Spec and docs to read

There are no spec or doc markdown files in this worktree. This prompt is the authoritative specification for the item. Read the existing code paths it points at before changing anything:

- the pack loading / parsing code in the repository (the code that reads a JSON pack from disk and produces the in-memory pack value),
- the pack checksum computation and any canonical-serialisation helpers it uses,
- the startup / bootstrap path where packs are loaded at service start (so you know how a load failure is surfaced as a startup failure),
- `go.mod` to confirm the Go version and existing dependency set.

## Task scope

1. Add `github.com/google/cel-go` as a dependency. It must be the **only new direct module dependency**. `go.mod` and `go.sum` may change as a result (including transitive entries), and `go mod tidy` may be run for that purpose.
2. Extend the JSON pack format with **named boolean guards**: each guard has a name, a CEL expression source string, and is expressed over the pack's **declared inputs**. Follow the existing JSON naming/struct-tag conventions of the pack type. Declared inputs carry a name and a type; that declaration set is the input schema a guard is checked against.
3. At **load time**, build a CEL environment from the pack's declared input schema, parse and type-check each guard expression, and require the result to be a boolean. Compilation and type-checking happen during pack load — before the service reports itself started.
4. A guard that fails to parse, fails to type-check, or type-checks to a non-boolean must fail the pack load with an error that **names the offending guard** (its guard name, and the pack it came from if the loader has that context). That error must propagate so service startup fails.
5. Include each guard's **name, expression source, and its input schema** in the pack checksum, using the existing checksum mechanism. Serialisation feeding the checksum must be deterministic: guards and inputs in a stable order regardless of JSON key order, so that identical logical packs always produce identical checksums and any change to a guard expression or to the input schema changes the checksum.
6. Keep guards available on the loaded pack value with their compiled/checked form retained for later use, but do not evaluate them anywhere.

## What to build on

Reuse the existing pack loader and checksum code rather than introducing a parallel loader. Put the new guard/compilation logic in a focused unit (a new package or file set under the existing pack area) with its own exported constructor that the loader calls, so it can be tested without spinning up the service. Reuse whatever canonical ordering / hashing helpers the checksum already uses; if none exist, add a small deterministic encoder in the same place. Match the repository's existing error-wrapping style and logging conventions.

## Out of scope

- Evaluating guards (no runtime predicate evaluation, no request-time enforcement).
- Policy editing, authoring APIs, or UI for guards.
- Guard evaluation results, caching, or metrics.
- Any change to database migrations.
- Changing the checksum algorithm for existing pack fields beyond adding guard data to the checksummed content.

## Tests

Add Go tests covering every case below, using the repository's existing test conventions and fixtures. Each Given/When/Then case must exist as a distinct test.

1. **Invalid guard: non-boolean-typed expression.**
   Given a pack whose guard compares a boolean input to the integer `1` (e.g. `flag` declared boolean, expression `flag == 1`),
   When the pack is loaded at service startup,
   Then loading fails and the returned error names the guard; assert on the guard name in the error text, and assert that the startup path surfaces that error rather than continuing.

2. **Invalid guard: undeclared field.**
   Given a pack whose guard references an input that is not declared in the pack's input schema,
   When the pack is loaded at service startup,
   Then loading fails and the returned error names the guard.

3. **Valid packs differing only by a guard expression.**
   Given two packs that are identical except for the source of one guard expression (both expressions type-check to boolean over the same declared inputs),
   When both are loaded,
   Then both load and compile without error, and their computed checksums differ.

Also add tests for: a valid pack with no guards (loads, checksum stable), a guard whose expression has a syntax error (load fails, error names the guard), and determinism (the same pack content with JSON keys in a different order yields the same checksum; changing the declared input schema alone yields a different checksum). Run the tests repeatedly / assert equality rather than relying on map iteration order.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run` passes with no new findings; do not add `//nolint` directives or otherwise disable checks.
- `go test -race ./...` passes with the test database configured the way the repository's tests expect, including the new tests. No `t.Skip` anywhere in the new or changed tests.
- Coverage: at least **85%** per package for packages you touched, and at least **90%** for any new package you introduce. Check with `go test -coverprofile` and report the numbers for the changed/new packages.
- `github.com/google/cel-go` is the only new direct dependency in `go.mod`; `go.mod`/`go.sum` changes are limited to that.
- No migration files added or edited.
- All new and changed files are inside the current directory.

## Shell rules

- Run commands from the current directory; never `cd` outside it.
- Never run `git worktree`, `git checkout -b`, `git branch`, `git commit`, `git push`, or any command that creates a branch, worktree, or tag.
- Network access is allowed only for fetching modules needed by `go get` / `go mod tidy` for `github.com/google/cel-go`. Do not fetch anything else.
- Do not delete or rewrite unrelated files to make checks pass.
- If a tool is unavailable locally, report that in your summary rather than working around it by disabling checks.

## Finish summary

When done, reply with a short summary: files added/changed, the exact `cel-go` version added, how guards are represented and checksummed, the tests added and their mapping to the three Given/When/Then cases above, and the coverage and lint/test command results.