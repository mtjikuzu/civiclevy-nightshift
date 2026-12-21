Pull request #75 for backlog E4e (Verify terminal grounds against trusted evidence) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50436576776/job/155622535998
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=75

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_reliability_rating: ERROR (actual 3 GT threshold 1)

## Open SonarQube issues on the pull request
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKMURqqvqd8CN3E_cKJ)
- [MINOR] Group together these consecutive parameters of the same type. (AaKMUR1uvqd8CN3E_cKo)
- [CRITICAL] Define a constant instead of duplicating this literal "/evidence_references" 3 times. (AaKMUR1uvqd8CN3E_cKn)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKMUR1uvqd8CN3E_cKp)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKMUR1uvqd8CN3E_cKq)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKMUR1uvqd8CN3E_cKr)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKMUR1uvqd8CN3E_cKs)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKMURsHvqd8CN3E_cKK)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKMURzbvqd8CN3E_cKd)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKMURzbvqd8CN3E_cKe)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKMURzbvqd8CN3E_cKf)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKMUR2Yvqd8CN3E_cKz)
- [CRITICAL] Define a constant instead of duplicating this literal 6 times. (AaKMUR2Lvqd8CN3E_cKw)
- [CRITICAL] Define a constant instead of duplicating this literal 6 times. (AaKMUR2Lvqd8CN3E_cKx)
- [CRITICAL] Define a constant instead of duplicating this literal 3 times. (AaKMUR2Lvqd8CN3E_cKy)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKMUR2Lvqd8CN3E_cKv)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKMURs_vqd8CN3E_cKL)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKMUR1Ovqd8CN3E_cKm)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKMURyVvqd8CN3E_cKa)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKMURqYvqd8CN3E_cKH)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.