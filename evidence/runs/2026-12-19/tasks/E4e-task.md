# Task: E4e — Verify terminal grounds against trusted evidence

You are working in the repository worktree that is already your current directory. Work **only** in this directory. Do not create git worktrees or branches, do not `cd` out of it, and do not write, generate, or stage anything outside it. All commands run from the current directory.

## Before you code

There are **no spec or doc markdown files in this worktree** for this item, so the description below is the authoritative requirement. Read the codebase first:

1. Inspect the repository layout and find the code delivered by the dependency item E4d: the terminal-grounds model, the case-closure/approval flow, the outcome/status enum, the case party or linked-person model, the repository layer, the HTTP/handler layer (if any), and the SQL migrations.
2. Read the existing style: error wrapping, validation, transaction handling, test helpers, test-database bootstrap, fixture/fake patterns, and how adapters or external services are currently abstracted (if at all).
3. Follow the conventions you find rather than inventing new ones. If something is genuinely ambiguous (e.g. which outcome value emigration maps to), pick the option closest to existing code and record the choice in your finish summary.

## Task scope

Replace trust in caller assertions with verification through a **local** verification adapter (an in-process adapter implementation with deterministic fixtures/seeds — no network, no live feeds) and enforce documentary proof when the adapter cannot confirm a terminal ground.

Build:

1. **Verification adapter contract.** Define an interface (and its local implementation) that the service calls to confirm terminal grounds. At minimum it must be able to:
   - confirm a death against the civil source, returning a confirmation record (issuer, external reference, confirmed-on date) and any officials the source returns, including **executor details** (name, contact/address, identifier, relationship/capacity);
   - confirm company-side terminal events (dissolution, liquidation, ordinary company closure), returning a confirmation record and any returned officer/liquidator details;
   - report an authoritative **not-confirmed / not-found / unavailable** result distinctly from a confirmed result, so callers can tell "no confirmation" from "error".
   The adapter must be injectable so tests can supply stubs, and the production construction path must use only the local implementation.

2. **Trusted-evidence rules.** A caller-provided assertion (a boolean/positive flag, a free-text note, or any client-supplied "confirmed" field) must **never** be sufficient to approve a terminal ground. Approval requires either a confirmation from the adapter or specific attached documentary evidence. Concretely:
   - Confirmed death → approval may proceed on the adapter's confirmation.
   - Unconfirmed death → require documentary proof (death certificate / equivalent evidence kind).
   - Ordinary closure → adapter confirmation or documentary proof as applicable.
   - **Dissolution, liquidation, and permanent emigration** without authoritative confirmation → require the **specific** documentary proof for that ground (e.g. a liquidator certificate for liquidation, an emigration/exit proof for permanent emigration). A generic or unrelated evidence document must not satisfy the requirement; the failure must name the missing evidence kind.

3. **Evidence model and attachment.** Persist attached evidence with kind, reference, issuer, issue date, and a verified/attached state, linked to the case and to the terminal ground it supports. Adding evidence in the wrong kind or unattached to the case must not unblock approval. If a schema change is required, add a **new** sequential migration; never edit an existing one.

4. **Automatic executor/official linking.** When the adapter returns executor (or equivalent official) details for a confirmed terminal ground, the same case must automatically link that person with the appropriate role, sourced from the confirmation, without the officer entering them a second time. Linking must be idempotent: re-evaluating the same confirmation (repeat call, retry, re-verification) must not create a duplicate party link.

5. **Distinct outcomes.** Retain **Liquidated** as a distinct terminal outcome alongside the ordinary closure outcome and the death outcome. A verified liquidation must close the case as `Liquidated` and that value must be distinguishable in the domain model, the repository persistence, and any exposed read/response shape. Do not collapse liquidation into ordinary closure or death.

6. **Approval gate.** Approval of a case closure/terminal ground must be blocked until either the adapter confirms it or the required documentary proof is attached and verified. The blocked path must return a typed/domain error identifying the ground and the missing evidence kind, and must not persist partial state (no half-written outcome, no orphan evidence link).

7. **Wire it into the existing flow.** Replace the E4d behaviour that accepted the caller's assertion in the existing handling path; update validation and request/response mapping so a caller-supplied confirmation flag is rejected or ignored and cannot reach the approval decision.

## Out of scope

- Estate administration, probate/executor duties after death, inheritance, and any downstream handling of the executor beyond linking them to the case.
- Live feeds, network calls, real registry integrations, credentials, retries against remote services, background polling, or scheduling.
- New UI, reporting, notifications, or unrelated refactors of E4d code.

## Tests — every Given/When/Then case must exist as a named test

Implement each of the following as an automated test (unit and/or integration against the test database, whichever the repository style dictates):

1. **Confirmed death auto-links the executor.**
   - Given a death terminal ground with effective date **4 May**
   - When the civil adapter returns confirmation together with an executor
   - Then the case is linked to that executor automatically, and the officer does not have to enter the executor a second time (assert a single party link exists with the executor role, and that repeating verification does not create a second link).

2. **Liquidation requires specific proof and closes as Liquidated.**
   - Given one liquidation request **without** adapter confirmation
   - When the caller supplies only a positive flag (and no evidence)
   - Then approval is refused and the failure requires a **liquidator certificate**
   - And after a verified liquidator certificate is attached, approval succeeds and the case closes with outcome `Liquidated`
   - And `Liquidated` is asserted to be distinct from the ordinary closure outcome and from the death outcome.

3. **Permanent emigration requires documentary proof.**
   - Given one permanent-emigration request without authoritative confirmation
   - When the required documentary proof is missing
   - Then approval fails, naming the missing evidence kind
   - And once the required evidence is attached (and verified), approval succeeds.

Add tests for the supporting behaviour you introduce: adapter not-confirmed/not-found/unavailable results take the proof-required path rather than crashing or approving; a caller-supplied confirmation flag cannot satisfy any ground; evidence of an unrelated kind does not unblock approval; approval failure leaves no partial persisted state; persistence round-trips all outcomes including `Liquidated`; and migration/schema coverage for any new table/column. Keep tests deterministic — no network, no sleeps, no time-of-day dependence (inject a clock if needed).

## Done criteria

- `gofmt -l .` reports nothing.
- `go vet ./...` passes.
- `golangci-lint run ./...` passes with the repository's existing configuration.
- `go test -race -count=1 ./...` passes, with the test database available through the same environment variables the existing test suite already uses. Run the database-backed tests, not just unit tests.
- Coverage: at least **85%** per package you touched; at least **90%** for any package you create.
- No existing migration file is edited; any schema change is a new sequential migration.
- No `//nolint`, no `t.Skip`, no skipped/disabled tests, no lint suppressions, no build tags used to dodge checks.
- No caller-supplied confirmation assertion can influence the approval decision.
- All three Given/When/Then cases above exist as named tests and pass.

## Shell rules

- Run all commands from your current directory.
- Never create branches, worktrees, or clones; never push; never write outside the worktree.
- No network access: no `go get` fetching new external dependencies — implement with the standard library and dependencies already in the module. Fix any module graph problems by using what is present.
- If a command fails, read the output and fix the cause; do not silence it with flags, suppressions, or test skips.
- Use the migration tooling and test helpers already in the repository; inspect them before writing new ones.

## Finish summary

End with a short summary covering: what you added and where (packages, adapter contract, evidence model, outcome mapping); how executor linking is made idempotent; the evidence kinds you defined and which grounds require which; any judgement calls (e.g. what outcome permanent emigration maps to) and why; the names of the tests for the three Given/When/Then cases; the coverage numbers per touched package; and the exact commands you ran with their results.