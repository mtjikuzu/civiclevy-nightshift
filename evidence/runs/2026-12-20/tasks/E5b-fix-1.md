Pull request #88 for backlog E5b (Clear and hand over the dossier) is red after shipping. This is fix round 1.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50562406174/job/156015739865
- SonarCloud Code Analysis: FAILURE — https://sonarcloud.io/dashboard?id=mtjikuzu_civiclevy&pullRequest=88

## Failing SonarQube quality gate conditions (gate: ERROR)
- new_reliability_rating: ERROR (actual 3 GT threshold 1)

## Open SonarQube issues on the pull request
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKQ-mWEyNBwEFzw9Eot)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 18 to the 15 allowed. (AaKQ-mWMyNBwEFzw9Eou)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 19 to the 15 allowed. (AaKQ-mWAyNBwEFzw9Eor)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 26 to the 15 allowed. (AaKQ-mWAyNBwEFzw9Eos)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 17 to the 15 allowed. (AaKQ-mFhyNBwEFzw9Eop)
- [CRITICAL] Define a constant instead of duplicating this literal 3 times. (AaKQ-mW5yNBwEFzw9Eox)
- [CRITICAL] Define a constant instead of duplicating this literal 5 times. (AaKQ-mW5yNBwEFzw9Eoy)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKQ-mW5yNBwEFzw9Eov)
- [MAJOR] Use IS NULL and IS NOT NULL instead of direct NULL comparisons. (AaKQ-mW5yNBwEFzw9Eow)
- [CRITICAL] Refactor this method to reduce its Cognitive Complexity from 16 to the 15 allowed. (AaKQ-mTSyNBwEFzw9Eoq)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.