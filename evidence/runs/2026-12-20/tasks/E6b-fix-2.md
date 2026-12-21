Pull request #91 for backlog E6b (Quarantine unverified migrated records) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50580625568/job/156072756714
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=91

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_reliability_rating: ERROR (actual 3 GT threshold 1)

## Open SonarQube issues on the pull request
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 20 to the 15 allowed. (AaKRt5nSi3wRhyAgeQyL)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 32 to the 15 allowed. (AaKRt5nSi3wRhyAgeQyM)
- [MAJOR] Update this function so that its implementation is not identical to "derefTrim" on line 149. (AaKRt5yUi3wRhyAgeQyN)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKRt5yUi3wRhyAgeQyO)
- [CRITICAL] Define a constant instead of duplicating this literal "draft-" 3 times. (AaKRt5y7i3wRhyAgeQyS)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKRt5y7i3wRhyAgeQyT)
- [MINOR] Remove this comparison against the boolean literal. (AaKRt5yki3wRhyAgeQyP)
- [MINOR] Remove this comparison against the boolean literal. (AaKRt5yki3wRhyAgeQyQ)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKRt5yki3wRhyAgeQyR)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.