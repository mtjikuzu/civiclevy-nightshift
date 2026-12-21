# Task E2h: Permit verified emergency contact changes

You are in the repository’s current directory. Work only in this directory. Never create git worktrees or branches, and never write outside the current directory.

## Specification and docs to read first

No spec or doc markdown files were found in the worktree. Do not wait for or invent specification files. The authoritative requirements are the backlog item and Given/When/Then cases in this prompt.

Before coding, inspect the existing code and tests in the current directory for:

- Pack-level configuration and how pack-controlled options are read and defaulted.
- Emergency contact phone/email models and update paths.
- Existing OTP challenge and verification flow, including Tier 1 behavior.
- Alert dispatch and the existing two-alert behavior.
- Pending address request locking/reservation semantics.
- Active-request conflict behavior and how the active request ID is returned.
- Persistence and migration conventions.
- Existing test-database and race-test patterns.

## Task scope

Add pack-controlled permission for emergency phone and email updates while work is open.

Required behavior:

- The emergency contact update option is controlled by the pack. If the option is absent or disabled, emergency contact changes are not permitted.
- When enabled, emergency phone and email updates require the existing OTP verification flow.
- A successful verified update sends both existing alerts.
- A successful update preserves the lock/reservation held by the pending address request: it must not release, reassign, or invalidate that lock.
- A stale OTP decision must not overwrite a later contact change. Apply the verification decision against the contact state it verified, using the repository’s transactional/optimistic-concurrency conventions. If the contact changed after verification began, reject or conflict without overwriting the newer contact or sending inappropriate alerts.
- When the option is disabled during an open request, submitting an emergency email or phone change must conflict using the existing active-request conflict semantics, including the active request ID, and must send no alerts.
- Use the existing OTP, alert, pack-configuration, request-lock, and conflict mechanisms rather than introducing parallel implementations.

## Out of scope

- Emergency changes to bank details.
- Redefining OTP mechanics or Tier 1 rules.
- Changing the existing lock/reservation model beyond preserving it for this flow.
- New notification channels or generic alert redesign.
- UI work or unrelated API changes.
- Broad refactors outside the emergency-contact update path.
- Editing existing migrations.

## Required tests

All Given/When/Then cases must be implemented as tests. Add focused tests for the following:

1. **Enabled Tier 1 phone update with a pending request**
   - Given a pending address request holding its lock/reservation and emergency contact changes enabled for the pack, when the owner verifies a Tier 1 phone update, then the update succeeds, both numbers receive alerts, and the pending request keeps its lock/reservation.

2. **Disabled option with an open request**
   - Given the same open/pending request with emergency contact changes disabled, when an emergency email change is submitted, then it conflicts with the active request ID, sends no alerts, and does not mutate the contact or release the lock.

3. **Enabled email update**
   - Given emergency contact changes enabled and a pending request, when the owner verifies an email update, then the update succeeds, both numbers receive alerts, and the pending request keeps its lock/reservation.

4. **Stale verification decision**
   - Given OTP verification starts against one contact state and the contact is later changed, when the stale decision is applied, then the newer contact is not overwritten and the operation conflicts or is rejected according to existing concurrency semantics.

5. **Missing or invalid OTP**
   - Given an enabled pack and a pending request, when an emergency contact update is attempted without valid OTP verification, then it is rejected, no alerts are sent, and the lock/reservation remains unchanged.

6. **Disabled option for phone**
   - Given emergency contact changes disabled, when an emergency phone change is submitted during an open request, then it conflicts with the active request ID and sends no alerts.

7. **Absent or defaulted pack option**
   - Given the pack option is absent or defaulted, then emergency contact changes are treated as disabled according to the pack’s existing default semantics.

## Done criteria

- `gofmt` is clean.
- `go vet` passes.
- `golangci-lint` passes with no new suppressions.
- `go test -race` passes using the existing test database configuration.
- Coverage is at least 85% for each touched package and at least 90% for any new package.
- Do not edit existing migration files. If persistence changes are genuinely required, add a new migration following repository conventions.
- Do not add `nolint` directives or `t.Skip`.
- Existing public behavior outside E2h remains unchanged.

## Shell rules

- Run commands from the current directory.
- Do not change directory outside the current directory.
- Do not create git worktrees or branches.
- Do not write files outside the current directory.
- Use the repository’s existing test-database configuration for race tests.
- Do not use destructive database resets outside the isolated test database.

## Finish summary

Provide a short summary of the implementation, the tests added, the commands run, the resulting coverage, and whether any new migration was needed.