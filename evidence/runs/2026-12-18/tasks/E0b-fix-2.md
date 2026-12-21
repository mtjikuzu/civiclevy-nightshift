Pull request #40 for backlog E0b (Evaluate customs eligibility under a cost limit) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50183550688/job/154762449306
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=40

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_security_rating: ERROR (actual 3 GT threshold 1)

## Open SonarQube issues on the pull request
- [MAJOR] Dependency versions are not predictable if the lock file (go.sum) is missing. (AaKGWaEML5G39Pjx9qZF)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 19 to the 15 allowed. (AaKGWaDtL5G39Pjx9qZC)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 39 to the 15 allowed. (AaKGWaD4L5G39Pjx9qZD)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 51 to the 15 allowed. (AaKGWaD4L5G39Pjx9qZE)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKGWaDgL5G39Pjx9qZA)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 19 to the 15 allowed. (AaKGWaDgL5G39Pjx9qZB)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 18 to the 15 allowed. (AaKGWaC5L5G39Pjx9qY-)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 18 to the 15 allowed. (AaKGWaC5L5G39Pjx9qY_)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKGWZ_LL5G39Pjx9qY7)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKGWaC5L5G39Pjx9qY8)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKGWaC5L5G39Pjx9qY9)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.