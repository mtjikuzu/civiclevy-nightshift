Tirion task: E2i — Apply the full contact and identity tiers

Worktree rules
- Work only in your current directory. Do not create git worktrees or branches, and do not run `git worktree`, `git branch`, `git checkout -b`, or `git switch -c`.
- Never write outside the current directory. Do not modify files outside it.
- Dependencies E2e and E2g are expected to be present. Build on their existing implementation rather than reimplementing change-request, Tier 1/Tier 2, confirmation, review, or approval machinery.

Spec and documentation
- No spec or doc markdown files are present in the worktree. Do not invent, create, or reference any. Use the item description and the existing code and tests as the source of truth.

Task scope
- Extend the contact and identity change-request flow to support the full tier model.
- Support correspondence and postal preferences as Tier 1 changes with immediate out-of-band confirmation.
- Support documented legal name changes and financial year end changes, and classify both as Tier 3 in the example pack.
- Require step-up authentication, evidence/proof, and independent approval for every Tier 3 change, including legal name changes and financial year end changes, even when the request has already achieved a definitive match.
- Enforce that contributors cannot approve change requests. Approval must be performed by an independent checker who is not the requester and who satisfies the repository's existing independent-approval rules.
- Preserve the existing printed-field rules and validations.
- Ensure a Tier 3 change cannot take effect without the required step-up authentication and evidence, and that a complete Tier 3 request still requires independent approval.
- Ensure the Tier 1 postal preference path produces one immediate out-of-band confirmation to the owner and does not create a review task.

What to build on
- Reuse the existing change-request domain model, tier classification, request submission, confirmation delivery, review task creation, step-up authentication, evidence attachment, definitive-match handling, and approval/checker authorization from E2e and E2g.
- Reuse existing role checks for contributors and checkers instead of adding a parallel authorization mechanism.
- Reuse the existing example-pack classification data and update it for legal name changes and financial year end changes.
- Follow existing repository conventions for errors, persistence, events, and test helpers.

Out of scope
- Changes to identity numbers are out of scope. Do not implement identity-number changes or weaken existing restrictions on them.
- Do not reinterpret or replace the existing Tier 1/Tier 2 behavior beyond what this item requires.
- Do not change unrelated printed-field semantics.

Required tests
Add automated tests covering at least these Given/When/Then cases exactly:

1. Given a verified Tier 1 postal preference change, when committed, then the owner gets 1 immediate confirmation without a review task.
2. Given a legal name change or a year end moving from 28 February to 31 December, when submitted without step-up or proof, then neither can take effect and a complete request still needs an independent checker.

Also cover the following behaviors with tests:
- Legal name changes and financial year end changes are classified as Tier 3 in the example pack.
- A Tier 3 legal name or financial year end change cannot take effect when step-up authentication is missing or evidence/proof is missing.
- A complete Tier 3 request with step-up and evidence still requires independent approval and does not auto-apply, even after a definitive match.
- A contributor cannot approve a change request.
- An independent checker who is not the requester can approve a complete Tier 3 request.
- The Tier 1 postal preference path sends exactly one immediate confirmation and creates no review task.

Testing and quality requirements
- Run `gofmt`, `go vet`, `golangci-lint`, and race-enabled tests against the test database.
- Do not add `//nolint` directives and do not use `t.Skip`.
- Maintain at least 85% coverage per package and at least 90% coverage for any new package.
- Do not edit existing migration files. If a schema change is genuinely required, add a new migration following repository conventions and keep existing migrations untouched.
- Tests must be deterministic and must not depend on external network access.

Shell rules
- Run all commands from the current directory. Do not `cd` outside it.
- Use non-interactive commands only.
- Do not install global tools or modify system configuration.
- Use the repository's documented test-database setup and environment variables; do not hardcode credentials or database URLs in committed code.
- Prefer repository-provided scripts or targets when they exist.

Done criteria
- All required behavior and tests above are implemented.
- `gofmt` reports no changes.
- `go vet` passes.
- `golangci-lint` passes.
- Race-enabled tests pass with the test database.
- Coverage thresholds are met.
- No existing migrations are edited, and no `nolint` or `t.Skip` is introduced.

Finish with a short summary of the changes, the tests added, and the commands run with their results.