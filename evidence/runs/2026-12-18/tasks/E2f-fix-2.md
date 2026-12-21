Pull request #49 for backlog E2f (Check walk-in authority and shared accounts) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50206138986/job/154838970898
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=49

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_reliability_rating: ERROR (actual 3 GT threshold 1)

## Open SonarQube issues on the pull request
- [CRITICAL] Define a constant instead of duplicating this literal "evidence references must be 8 to 32 letters or digits" 3 times. (AaKG5lyW4EYrtthZQuah)
- [MINOR] Group together these consecutive parameters of the same type. (AaKG5l9o4EYrtthZQuak)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKG5l764EYrtthZQuai)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKG5l764EYrtthZQuaj)
- [MINOR] Remove this comparison against the boolean literal. (AaKG5l-V4EYrtthZQual)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKG5l-V4EYrtthZQuam)
- [MINOR] Remove this comparison against the boolean literal. (AaKG5l-V4EYrtthZQuan)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.