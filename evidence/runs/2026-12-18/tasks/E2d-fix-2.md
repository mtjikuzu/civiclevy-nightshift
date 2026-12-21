Pull request #47 for backlog E2d (Verify replacement identity documents) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50198042199/job/154812017924
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=47

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_reliability_rating: ERROR (actual 3 GT threshold 1)

## Open SonarQube issues on the pull request
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426aW)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426aX)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 19 to the 15 allowed. (AaKGsWZDoMmQM4L426aY)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426aZ)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426aa)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426ab)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426ac)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426ad)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGsWZDoMmQM4L426ae)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 20 to the 15 allowed. (AaKGsWZDoMmQM4L426af)
- [CRITICAL] Define a constant instead of duplicating this literal "GET, POST" 3 times. (AaKGsWbvoMmQM4L426an)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 25 to the 15 allowed. (AaKGsWbdoMmQM4L426am)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKGsWdBoMmQM4L426aq)
- [MAJOR] This function has 12 parameters, which is greater than the 7 authorized. (AaKGsWdBoMmQM4L426ar)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKGsWdBoMmQM4L426at)
- [MINOR] Group together these consecutive parameters of the same type. (AaKGsWdBoMmQM4L426as)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKGsWdBoMmQM4L426au)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKGsWdBoMmQM4L426av)
- [MAJOR] This function has 10 parameters, which is greater than the 7 authorized. (AaKGsWdBoMmQM4L426aw)
- [MAJOR] This function has 10 parameters, which is greater than the 7 authorized. (AaKGsWdBoMmQM4L426ax)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.