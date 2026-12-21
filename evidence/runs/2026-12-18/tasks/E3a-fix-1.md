Pull request #51 for backlog E3a (Monitor returns due before suspension) is red after shipping. This is fix round 1.
Work in the existing worktree for this item, fix the code, and leave the changes uncommitted for the crew to commit and push. Do not commit, push, or change branches.

## Failing CI checks (status: red)
- build: FAILURE — https://github.com/mtjikuzu/civiclevy/actions/runs/50211062136/job/154855431808

## Failing SonarQube quality gate conditions (gate: unavailable)
- (no failing quality gate conditions reported; gate status: unavailable)

## Open SonarQube issues on the pull request
- (no open SonarQube issues reported on the pull request)

Fix the code so the CI checks and the SonarQube quality gate are green. Address coverage, duplication and complexity in the code. Never change the quality gate, SonarQube settings or project configuration, and never mark issues as won't-fix, false positive or resolved without fixing them. Re-run gofmt, go vet, golangci-lint and the tests locally with the test database, then finish with a short summary of what changed. Do not start other work.