Pull request #87 for backlog E5a (Open a verified transfer case) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50554811529/job/155991742108
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=87

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_coverage: ERROR (actual 65.5 LT threshold 80)
- new_duplicated_lines_density: ERROR (actual 4.3 GT threshold 3)

## Open SonarQube issues on the pull request
- [CRITICAL] Define a constant instead of duplicating this literal "reference to an unknown office" 3 times. (AaKQsSO_r3C4QNlF4SqQ)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKQsR61r3C4QNlF4SqO)
- [MINOR] Group together these consecutive parameters of the same type. (AaKQsR61r3C4QNlF4SqP)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.