Pull request #48 for backlog E2e (Route amendments by verification tier) is red after shipping. This is fix round 2.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50201917669/job/154825078996
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=48

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_reliability_rating: ERROR (actual 3 GT threshold 1)

## Open SonarQube issues on the pull request
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKGyhnAbhSRBp0pvHp0)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 24 to the 15 allowed. (AaKGyhnAbhSRBp0pvHp1)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 29 to the 15 allowed. (AaKGyhnAbhSRBp0pvHp2)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKGyhnAbhSRBp0pvHp3)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKGyho8bhSRBp0pvHp7)
- [MAJOR] This function has 8 parameters, which is greater than the 7 authorized. (AaKGyho8bhSRBp0pvHp8)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKGyhrEbhSRBp0pvHqE)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 19 to the 15 allowed. (AaKGyhqmbhSRBp0pvHp_)
- [MAJOR] This function has 10 parameters, which is greater than the 7 authorized. (AaKGyhhzbhSRBp0pvHpv)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKGyhqBbhSRBp0pvHp-)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 28 to the 15 allowed. (AaKGyhoRbhSRBp0pvHp4)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 18 to the 15 allowed. (AaKGyhoRbhSRBp0pvHp5)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 23 to the 15 allowed. (AaKGyhmHbhSRBp0pvHpw)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGyhmHbhSRBp0pvHpx)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 26 to the 15 allowed. (AaKGyhmHbhSRBp0pvHpy)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGyhmHbhSRBp0pvHpz)
- [MAJOR] This function has 9 parameters, which is greater than the 7 authorized. (AaKGyho8bhSRBp0pvHp6)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKGyhr0bhSRBp0pvHqQ)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKGyhr-bhSRBp0pvHqR)
- [MINOR] Remove this unnecessary variable declaration and use the expression directly in the condition. (AaKGyhr-bhSRBp0pvHqS)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.