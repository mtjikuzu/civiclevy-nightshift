# Task: Route amendments by verification tier (E2e)

You are working in the item worktree, which is your current directory. Work only in this directory. Do not create git worktrees or branches, and do not write anything outside this directory.

## Spec and docs to read

No spec or doc markdown files exist in this worktree. The authoritative requirements for this item are the description and the Given/When/Then cases reproduced below. Before writing code, discover the existing implementation you build on by reading the repository source directly — in particular the roadmaps E2b and E1c work already landed (pack tiers, amendment submission, verification/registry checks, and approval flows). Grep and read that code rather than assuming package or symbol names.

## Task scope

Route every amendment by verification tier:

- Compute the effective tier of an amendment as the **highest pack tier among the changed fields**. A single amendment touching several fields takes the maximum tier across those fields, not the tier of the first or the average.
- **Tier 1 (verified low-risk, self-service):** when the owner verifies the one-time code, the change commits immediately without entering a review queue. Alerts are sent to both the old and the new contact values.
- **Tier 2 (medium risk):** requires a registry check. If the check is conclusive and passes, proceed per the existing Tier 2 flow. If the check is **inconclusive**, the amendment is held pending review and the **old value remains effective** until review completes.
- **Tier 3 (high risk):** requires step-up authentication, supporting evidence, and independent approval. Neither the bank change nor any accompanying change in the same amendment takes effect until bank verification and independent approval are both satisfied. While a Tier 3 amendment that touches bank details is pending, **pending refunds are flagged for hold**.
- Routing must be deterministic and recorded on the amendment so later inspection shows which tier was applied and why (which fields drove the tier).

Implementation notes:

- Reuse the tier definitions, pack data, one-time-code verification, registry check client, step-up/evidence and approval primitives already in the repository. Extend them rather than duplicating them.
- Enforce the gate at the point where an amendment transitions to committed/effective, not only at submission, so that a later tier recomputation or an out-of-order approval cannot bypass it.
- Any database changes must be additive and expressed in new migrations. Do not edit existing migration files.

## What to build on

- Existing amendment submission and change-set model (E1c, E2b).
- Existing pack tier definitions and tier lookup for fields.
- Existing verification primitives: one-time-code verification, registry check, step-up authentication, evidence attachment, and approval workflow.
- Existing notification/alert dispatch used for contact changes.
- Existing refund model, so pending refunds can be flagged for hold.

Follow the conventions of the surrounding code: same error wrapping style, same persistence and transaction patterns, same test helpers and test-database setup.

## Out of scope

- Live (real-provider) authentication or step-up integration. Use the existing stubs/fakes and test doubles.
- Paying, processing, or refunding money. Only flagging pending refunds for hold is in scope.
- Changing the pack tier definitions themselves, or the review queue's own UI/API surface beyond what routing needs.
- Retrofitting or migrating historical amendments that were already committed.

## Tests — every Given/When/Then case must exist as an executable test

Cover at minimum these three scenarios, plus edge cases you identify:

1. **Tier 1 phone change.** Given a Tier 1 phone change, when the owner verifies the one-time code, then the change commits without a review queue entry and alerts go to both the old and the new contacts. Assert: no review-queue record is created; exactly one alert is dispatched to the old phone and one to the new phone; the change is effective.
2. **Tier 2 address change, inconclusive check.** Given a Tier 2 address change with an inconclusive registry check, when submitted, then the old address remains effective pending review. Assert: the amendment is in pending-review state, the effective address is unchanged, and the pending new address is stored but not applied.
3. **Combined Tier 3 phone + bank change.** Given a phone change and a Tier 3 bank change in the same amendment, when submitted with step-up proof and evidence, then pending refunds are flagged for hold and neither change takes effect before bank verification and approval. Assert: the computed tier is Tier 3 (the highest of the changed fields); pending refunds are flagged for hold; the phone change (even though it is low tier on its own) does not take effect early; both take effect only after bank verification and independent approval.
4. **Tier aggregation.** A multi-field amendment takes the maximum field tier regardless of field ordering.
5. **Gate cannot be bypassed.** Attempting to commit a Tier 2/3 amendment without the required check, step-up proof, evidence, or approval fails and leaves prior state effective.
6. **Negative/failure paths.** Failed registry check, missing evidence, missing step-up proof, and approval rejected each leave the old values effective.

Tests must exercise the real database path used by the package's existing tests (test database), not mocks of persistence. Use fakes only for external providers such as the registry-check client and the authentication step-up provider.

## Done criteria

- `gofmt -l .` reports no files.
- `go vet ./...` passes.
- `golangci-lint run` passes with no new suppressions. Do not add `//nolint` directives anywhere.
- `go test -race ./...` passes against the test database, with no `t.Skip` anywhere (do not skip tests; make them run).
- Coverage: at least **85% per package**, and at least **90% for any new package** you introduce. Verify with coverage output, not by assumption.
- No existing migration file is modified; any schema change is a new migration.
- No `nolint` comments and no `t.Skip` calls added.
- All three Given/When/Then cases above are present as named, passing tests.

## Shell rules

- Run every command from the root of your current directory.
- Never create a git worktree or a branch, and never write outside the current directory.
- Never touch anything outside the worktree, including your home directory caches or global tool config.
- Do not install new global tooling; use what the repository already provides.
- If a migration or test-database reset is needed, use the repository's existing make targets/scripts rather than ad-hoc commands.

## Finish summary

When done, reply with a short summary: what you implemented for tier routing, where the gate is enforced, the new tests (mapping each Given/When/Then case to its test name), the verification commands you ran with their results, and per-package coverage numbers. Keep it brief.