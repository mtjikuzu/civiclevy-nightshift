# Tirion Task — E1e: Route events by subscription

## Orientation

You are working inside the item worktree. Your current directory **is** the worktree root.

- Work only in your current directory. Never create git worktrees or branches, and never write outside the current directory.
- There are no spec or doc markdown files in this worktree, so do not look for or cite any. The authoritative scope for this item is this prompt, the item description, and the Given/When/Then cases below.
- Before writing code, read the existing event/outbox/dispatch code that item E1b introduced in your current directory: the local receiver today, its delivery-record persistence, its acknowledgement and retry path, and the committed-transition (event publication) path. Confirm how events are modelled, how payloads are serialised, and where the catch-all receiver is wired into startup. Also read the grants/authorisation types already in the repository so subscription filtering can reuse them rather than inventing a parallel concept.
- Identify the repository's existing conventions for test database setup and run the full suite once before changing anything so you have a baseline.

## Task scope

Replace the single catch-all local receiver with a destination registry plus explicit per-destination subscriptions, and route committed events through that registry.

1. **Destination registry.** Introduce a registry of local delivery destinations. A destination is registered with a stable identifier and an explicit set of event subscriptions (which committed event types / transition kinds it wants). Registration must be explicit and validated; no destination should receive events implicitly. The registry replaces the catch-all receiver as the thing the dispatcher consults when an event commits.
2. **Subscription matching.** On commit, the dispatcher resolves the set of subscribed destinations for that event and fans the event out to each of them independently. Unsubscribed destinations must be excluded before any payload is materialised for them.
3. **Grant filtering.** Each destination carries a grant; the payload delivered to a destination must be filtered to what that grant permits, so a destination never sees fields outside its grant. Filtering happens per destination — two destinations subscribed to the same event may receive different payload projections.
4. **Independent retry and acknowledgement.** Each destination has its own delivery record, its own acknowledgement state, and its own retry ordering. One destination being offline, slow, or retrying must not block, reorder, or delay another destination's acknowledgement, and must not duplicate or reorder events within a single destination's own stream. On recovery, an offline destination resumes with the events it missed, in the original commit order.
5. **No subscription, no trace.** A recipient that is not subscribed to an event must get nothing: no payload, no delivery record, no acknowledgement entry, no retry entry.
6. **Compatibility with E1b.** Preserve the existing commit-time semantics (an event is routed only after commit) and the existing delivery-record durability guarantees. Migrations already applied must not be edited; if the schema needs a subscription or destination dimension, add new migration files only.

## What to build on

- Build on the E1b local receiver, its dispatcher hook, its delivery-record store, and its retry/acknowledgement machinery — refactor them rather than adding a second parallel delivery path.
- Reuse the repository's existing grant and authorisation types for payload filtering.
- Reuse the existing event payload serialisation; do not introduce a new wire format for local delivery unless the existing one cannot express per-destination filtering.
- Extend existing test helpers and fixtures; keep test setup consistent with the repository's test-database conventions.

## Out of scope

- External brokers, message buses, or network transports of any kind. Destinations remain local.
- Changes to source decisions — anything upstream that decides *whether* or *what* to commit is untouched. This item only routes already-committed events.
- New public HTTP endpoints or API surface for managing subscriptions; registration is in-process configuration.
- Changing the grant model itself or adding new grant kinds.

## Tests — every case must exist as an executable test

Cover at minimum all of the following, each as its own test:

**Given 2 subscribers to 1 committed transition, when one is offline, then the other acknowledges immediately and the first receives the same event on recovery.**
- Register two destinations subscribed to the same event. Take one offline. Commit the transition. Assert the online destination's delivery record is acknowledged without waiting on the offline one, within the test's bounded time. Bring the offline destination back and assert it receives the identical event payload, in order, and acknowledges it.

**Given 1 unsubscribed recipient, when a taxpayer status change commits, then it receives no payload or delivery record.**
- Register a destination that is not subscribed to the taxpayer status change event. Commit the status change. Assert no payload was delivered to that destination and that no delivery record (and no retry/acknowledgement row) exists for it. Assert subscribed destinations still received the event, so the test proves filtering rather than a broken pipeline.

Additional cases to cover the new behaviour:
- Registration and validation: a destination with an empty subscription set receives nothing; registering the same identifier twice is rejected.
- Subscription matching: a destination subscribed to event A receives A and not B; a destination subscribed to both receives both.
- Grant filtering: two destinations with different grants subscribed to the same event receive different payload projections, and each projection excludes fields outside its grant; a destination whose grant permits nothing still records the event with a filtered/empty projection rather than leaking data.
- Independence: a destination that is failing and retrying does not delay a healthy destination's acknowledgement, and does not reorder the healthy destination's own stream.
- Per-destination ordering: multiple committed events delivered to one destination arrive in commit order, including across an offline/recovery cycle.
- No cross-destination duplication: an event committed once produces exactly one delivery per subscribed destination, and recovery does not redeliver events already acknowledged by that destination.

## Done criteria

- `gofmt -l .` reports nothing (or `gofmt -w` on changed files, verified clean).
- `go vet ./...` passes.
- `golangci-lint run` passes with no new findings.
- `go test -race ./...` passes against the test database, using the repository's existing test-database configuration (do not point tests at a production or shared database).
- Coverage: at least 85% per touched package, and at least 90% for any package newly created by this item. Measure with the repository's existing coverage command and state the numbers in your summary.
- No edited migrations: existing migration files are untouched; any schema change is a new migration file.
- No `//nolint` directives and no `t.Skip` added. If something genuinely cannot be tested, stop and explain instead of skipping.
- The catch-all local receiver path is gone (or reduced to a thin delegating shim with no remaining implicit fan-out), and no code path delivers to a destination that did not explicitly subscribe.

## Shell rules

- Use non-interactive, non-pager commands in the current directory; never use `cd` to leave the worktree and never write to paths outside it.
- Prefix long-running commands so they terminate on their own; do not leave background processes or dangling database connections behind.
- Clean up any test data or temporary fixtures your tests create.
- Do not run commands that mutate git history, create branches or worktrees, or push anywhere.
- If a command fails because of environment setup, diagnose it — do not work around it by disabling tests, adding skips, or loosening linters.

## Finish summary

When done, reply with a short summary containing: what you changed and where the registry, subscriptions, grant filtering, and per-destination retry/acknowledgement live; the list of test names covering the two Given/When/Then cases plus the additional cases; the exact commands you ran and their results (gofmt, go vet, golangci-lint, race tests); the per-package coverage numbers; and confirmation that sources decisions, external brokers, and existing migrations were left untouched.