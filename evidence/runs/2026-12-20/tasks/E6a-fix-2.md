Pull request #90 for backlog E6a (Register a proven liability on an officer's request) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50575061534/job/156055472706
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=90

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_reliability_rating: ERROR (actual 3 GT threshold 1)
- new_coverage: ERROR (actual 79.8 LT threshold 80)

## Open SonarQube issues on the pull request
- [CRITICAL] Define a constant instead of duplicating this literal "/selections" 3 times. (AaKRfLHGEQk7E0Bs7MrH)
- [CRITICAL] Define a constant instead of duplicating this literal "/selections/" 4 times. (AaKRfLGXEQk7E0Bs7MrG)
- [MINOR] Group together these consecutive parameters of the same type. (AaKRfLEgEQk7E0Bs7Mq2)
- [MINOR] Group together these consecutive parameters of the same type. (AaKRfLEgEQk7E0Bs7Mq3)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 22 to the 15 allowed. (AaKRfLEgEQk7E0Bs7Mq4)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKRfLCtEQk7E0Bs7Mqw)
- [MINOR] Group together these consecutive parameters of the same type. (AaKRfLCtEQk7E0Bs7Mqx)
- [MAJOR] This function has 13 parameters, which is greater than the 7 authorized. (AaKRfLCtEQk7E0Bs7Mqy)
- [MAJOR] This function has 17 parameters, which is greater than the 7 authorized. (AaKRfLCtEQk7E0Bs7Mqz)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKRfLCtEQk7E0Bs7Mq0)
- [MAJOR] This function has 11 parameters, which is greater than the 7 authorized. (AaKRfLCtEQk7E0Bs7Mq1)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKRfK0zEQk7E0Bs7Mqu)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKRfK0zEQk7E0Bs7Mqv)
- [MINOR] Remove this comparison against the boolean literal. (AaKRfLGIEQk7E0Bs7Mq7)
- [MINOR] Remove this comparison against the boolean literal. (AaKRfLGIEQk7E0Bs7Mq8)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKRfLGIEQk7E0Bs7Mq9)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKRfLGIEQk7E0Bs7Mq-)
- [MINOR] Remove this comparison against the boolean literal. (AaKRfLGIEQk7E0Bs7Mq_)
- [MINOR] Remove this comparison against the boolean literal. (AaKRfLGIEQk7E0Bs7MrA)
- [MINOR] Remove this comparison against the boolean literal. (AaKRfLGIEQk7E0Bs7MrB)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.