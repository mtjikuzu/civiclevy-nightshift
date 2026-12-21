Tirion task — E5c: Accept the transfer at the destination

Work only in the current directory. Never create git worktrees or branches. Never write outside the current directory.

Read first (source of truth; do not rely on unlisted docs):
- specs/roadmap-v1.2.md: E5c and E5b entries, especially dependencies, acceptance intent, and scope notes.
- specs/prd/prd-v1.2.md: sections covering transfer/handover acceptance, receiving-office authority, office and segment activation, history/audit, reservation release, and replacement certificate requests for changed addresses.
- ARCHITECTURE.md: domain/application boundaries, authorization, transaction and consistency rules, persistence, and history/audit patterns.
- specs/registry-build-pack.md: repository/build/test conventions and required quality gates.
- README.md: local test-database setup and documented test commands.
- specs/prd-coverage-audit.md: coverage and audit expectations.

Task scope:
Implement E5c on top of the E5b transfer/handover implementation. Destination acceptance requires explicit sign-off from the receiving office B. Only an appropriately authorized supervisor in receiving office B may accept. A supervisor in source office A must be rejected, with the transfer status unchanged as Transferred.

On a valid acceptance, atomically:
- activate the taxpayer in the destination office B and destination segment;
- preserve the taxpayer’s TIN;
- record both office decisions (sending/source and receiving/destination) and the prior assignment in history/audit;
- release the existing reservation;
- when the address changed, create exactly one replacement certificate request;
- keep the acceptance idempotent for the same idempotency key: repeating the accept request returns the same successful outcome and does not duplicate history, decisions, reservations, or replacement requests.

Ensure failures roll back all side effects. Use the existing error/authorization conventions and the existing transfer command/handler surface established by E5b; do not invent a parallel API.

Build on:
Use the existing E5b transfer/handover aggregate, state machine, repository, handlers, authorization, idempotency mechanism, taxpayer office/segment services, history/audit persistence, reservation handling, and certificate-request services. Reuse existing patterns and transaction boundaries rather than duplicating them.

Out of scope:
Do not change the TIN. Do not reopen past decisions. Do not allow source-office acceptance. Do not alter unrelated E5b behavior or add unrelated UI/API surface. Do not edit existing migrations; if a schema change is truly unavoidable, add a new migration instead.

Required tests — implement every Given/When/Then case as an automated test:
1. Given a handover from A to B, when a supervisor in A tries to accept it, then the request fails and the transfer status stays Transferred. Assert no acceptance side effects occurred.
2. Given a changed address, when B accepts twice with the same idempotency key, then the taxpayer is Active in B with exactly 1 replacement request and both office decisions are present in history; the second acceptance must not duplicate state or history.

Add focused tests for authorization, transaction rollback, reservation release, and idempotent duplicate handling as needed to meet coverage and correctness requirements.

Done criteria:
- gofmt is clean for changed Go code.
- go vet passes.
- golangci-lint passes.
- go test -race passes against the documented test database, using the repository’s test-database setup from README.md.
- Coverage is at least 85% for each package touched and at least 90% for any new package; report the measured coverage.
- No edited migration files.
- No nolint directives and no t.Skip calls or equivalent test bypasses.
- All required GWT tests are present and passing.

Shell rules:
- Run all commands from the current directory; do not cd outside it.
- Do not create or use git worktrees or branches.
- Use only the local repository and the test database; do not run destructive operations against shared or production databases.
- Do not modify vendor/generated files or unrelated code.
- If a check fails, fix the cause rather than suppressing it.

Finish with a short summary: what behavior changed, which packages were touched, tests and quality checks run, measured coverage, and any assumptions or follow-ups.