# CivicLevy night report — 2026-12-18

> The overnight engineering run began with a verification failure, while a batch of changes shipped and no rollbacks, blockers, or patrol issues were reported.

## What went wrong first

verify E0b failed

## Items shipped

- R14b: [https://github.com/mtjikuzu/civiclevy/pull/38](https://github.com/mtjikuzu/civiclevy/pull/38) — tests: 471 — cost: $0.0949 — time: 617s — SonarQube: OK
- E0a: [https://github.com/mtjikuzu/civiclevy/pull/39](https://github.com/mtjikuzu/civiclevy/pull/39) — tests: 485 — cost: $0.0328 — time: 484s — SonarQube: OK
- E0b: [https://github.com/mtjikuzu/civiclevy/pull/40](https://github.com/mtjikuzu/civiclevy/pull/40) — tests: 494 — cost: $0.1989 — time: 1727s — SonarQube: OK
- E1a: [https://github.com/mtjikuzu/civiclevy/pull/41](https://github.com/mtjikuzu/civiclevy/pull/41) — tests: 507 — cost: $0.0470 — time: 466s — SonarQube: OK
- E1b: [https://github.com/mtjikuzu/civiclevy/pull/42](https://github.com/mtjikuzu/civiclevy/pull/42) — tests: 532 — cost: $0.0812 — time: 652s — SonarQube: OK
- E1c: [https://github.com/mtjikuzu/civiclevy/pull/43](https://github.com/mtjikuzu/civiclevy/pull/43) — tests: 556 — cost: $0.0881 — time: 657s — SonarQube: OK
- E2a: [https://github.com/mtjikuzu/civiclevy/pull/44](https://github.com/mtjikuzu/civiclevy/pull/44) — tests: 562 — cost: $0.0941 — time: 662s — SonarQube: OK
- E2b: [https://github.com/mtjikuzu/civiclevy/pull/45](https://github.com/mtjikuzu/civiclevy/pull/45) — tests: 575 — cost: $0.1459 — time: 933s — SonarQube: OK
- E2c: [https://github.com/mtjikuzu/civiclevy/pull/46](https://github.com/mtjikuzu/civiclevy/pull/46) — tests: 584 — cost: $0.0747 — time: 641s — SonarQube: OK
- E2d: [https://github.com/mtjikuzu/civiclevy/pull/47](https://github.com/mtjikuzu/civiclevy/pull/47) — tests: 593 — cost: $0.3814 — time: 2514s — SonarQube: OK
- E2e: [https://github.com/mtjikuzu/civiclevy/pull/48](https://github.com/mtjikuzu/civiclevy/pull/48) — tests: 606 — cost: $0.7296 — time: 2891s — SonarQube: OK
- E2f: [https://github.com/mtjikuzu/civiclevy/pull/49](https://github.com/mtjikuzu/civiclevy/pull/49) — tests: 610 — cost: $0.3449 — time: 1917s — SonarQube: OK
- E2g: [https://github.com/mtjikuzu/civiclevy/pull/50](https://github.com/mtjikuzu/civiclevy/pull/50) — tests: 631 — cost: $0.1490 — time: 811s — SonarQube: OK
- E3a: [https://github.com/mtjikuzu/civiclevy/pull/51](https://github.com/mtjikuzu/civiclevy/pull/51) — tests: 639 — cost: $0.3072 — time: 2342s — SonarQube: OK
- E3b: [https://github.com/mtjikuzu/civiclevy/pull/52](https://github.com/mtjikuzu/civiclevy/pull/52) — tests: 664 — cost: $0.3346 — time: 1414s — SonarQube: OK
- E3c: [https://github.com/mtjikuzu/civiclevy/pull/53](https://github.com/mtjikuzu/civiclevy/pull/53) — tests: 680 — cost: $0.2163 — time: 907s — SonarQube: OK
- E3d: [https://github.com/mtjikuzu/civiclevy/pull/54](https://github.com/mtjikuzu/civiclevy/pull/54) — tests: 694 — cost: $0.3898 — time: 1044s — SonarQube: OK
- E4a: [https://github.com/mtjikuzu/civiclevy/pull/55](https://github.com/mtjikuzu/civiclevy/pull/55) — tests: 702 — cost: $0.2770 — time: 1132s — SonarQube: OK
- E4b: [https://github.com/mtjikuzu/civiclevy/pull/56](https://github.com/mtjikuzu/civiclevy/pull/56) — tests: 709 — cost: $0.1419 — time: 1019s — SonarQube: OK
- E4c: [https://github.com/mtjikuzu/civiclevy/pull/57](https://github.com/mtjikuzu/civiclevy/pull/57) — tests: 716 — cost: $0.1342 — time: 931s — SonarQube: OK
- E4d: [https://github.com/mtjikuzu/civiclevy/pull/58](https://github.com/mtjikuzu/civiclevy/pull/58) — tests: 727 — cost: $0.1448 — time: 1233s — SonarQube: OK

## Post-ship checks

- E0b fix round 1: ci_and_sonar -> pushed — cost: $0.0547 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E0b fix round 2: ci_and_sonar -> no_changes — cost: $0.0072 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E2d fix round 1: ci_and_sonar -> pushed — cost: $0.1677 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E2d fix round 2: ci_and_sonar -> no_changes — cost: $0.0252 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E2e fix round 1: ci_and_sonar -> pushed — cost: $0.3786 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E2e fix round 2: ci_and_sonar -> pushed — cost: $0.0562 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E2f fix round 1: ci_and_sonar -> pushed — cost: $0.0564 — failing checks: SonarCloud Code Analysis: FAILURE
- E2f fix round 2: ci_and_sonar -> no_changes — cost: $0.0329 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E3a fix round 1: ci_checks -> pushed — cost: $0.0696 — failing checks: build: FAILURE
- R14b final gate: CI green; SonarQube OK; fix rounds 0
- E0a final gate: CI green; SonarQube OK; fix rounds 0
- E0b final gate: CI green; SonarQube OK; fix rounds 2
- E1a final gate: CI green; SonarQube OK; fix rounds 0
- E1b final gate: CI green; SonarQube OK; fix rounds 0
- E1c final gate: CI green; SonarQube OK; fix rounds 0
- E2a final gate: CI green; SonarQube OK; fix rounds 0
- E2b final gate: CI green; SonarQube OK; fix rounds 0
- E2c final gate: CI green; SonarQube OK; fix rounds 0
- E2d final gate: CI green; SonarQube OK; fix rounds 2
- E2e final gate: CI green; SonarQube OK; fix rounds 2
- E2f final gate: CI green; SonarQube OK; fix rounds 2
- E2g final gate: CI green; SonarQube OK; fix rounds 0
- E3a final gate: CI green; SonarQube OK; fix rounds 1
- E3b final gate: CI green; SonarQube OK; fix rounds 0
- E3c final gate: CI green; SonarQube OK; fix rounds 0
- E3d final gate: CI green; SonarQube OK; fix rounds 0
- E4a final gate: CI green; SonarQube OK; fix rounds 0
- E4b final gate: CI green; SonarQube OK; fix rounds 0
- E4c final gate: CI green; SonarQube OK; fix rounds 0
- E4d final gate: CI green; SonarQube OK; fix rounds 0

## Items rolled back

None.

## Cost

| Item | Cost (USD) |
| --- | --- |
| E0a | $0.0328 |
| E0b | $0.1989 |
| E1a | $0.0470 |
| E1b | $0.0812 |
| E1c | $0.0881 |
| E2a | $0.0941 |
| E2b | $0.1459 |
| E2c | $0.0747 |
| E2d | $0.3814 |
| E2e | $0.7296 |
| E2f | $0.3449 |
| E2g | $0.1490 |
| E3a | $0.3072 |
| E3b | $0.3346 |
| E3c | $0.2163 |
| E3d | $0.3898 |
| E4a | $0.2770 |
| E4b | $0.1419 |
| E4c | $0.1342 |
| E4d | $0.1448 |
| R14b | $0.0949 |

Total: $4.4086

## Time

| Item | Time (s) |
| --- | --- |
| E0a | 484 |
| E0b | 1727 |
| E1a | 466 |
| E1b | 652 |
| E1c | 657 |
| E2a | 662 |
| E2b | 933 |
| E2c | 641 |
| E2d | 2514 |
| E2e | 2891 |
| E2f | 1917 |
| E2g | 811 |
| E3a | 2342 |
| E3b | 1414 |
| E3c | 907 |
| E3d | 1044 |
| E4a | 1132 |
| E4b | 1019 |
| E4c | 931 |
| E4d | 1233 |
| R14b | 617 |

## Patrol findings

None.

## Needs you

- Review and merge R14b: https://github.com/mtjikuzu/civiclevy/pull/38
- Review and merge E0a: https://github.com/mtjikuzu/civiclevy/pull/39
- Review and merge E0b: https://github.com/mtjikuzu/civiclevy/pull/40
- Review and merge E1a: https://github.com/mtjikuzu/civiclevy/pull/41
- Review and merge E1b: https://github.com/mtjikuzu/civiclevy/pull/42
- Review and merge E1c: https://github.com/mtjikuzu/civiclevy/pull/43
- Review and merge E2a: https://github.com/mtjikuzu/civiclevy/pull/44
- Review and merge E2b: https://github.com/mtjikuzu/civiclevy/pull/45
- Review and merge E2c: https://github.com/mtjikuzu/civiclevy/pull/46
- Review and merge E2d: https://github.com/mtjikuzu/civiclevy/pull/47
- Review and merge E2e: https://github.com/mtjikuzu/civiclevy/pull/48
- Review and merge E2f: https://github.com/mtjikuzu/civiclevy/pull/49
- Review and merge E2g: https://github.com/mtjikuzu/civiclevy/pull/50
- Review and merge E3a: https://github.com/mtjikuzu/civiclevy/pull/51
- Review and merge E3b: https://github.com/mtjikuzu/civiclevy/pull/52
- Review and merge E3c: https://github.com/mtjikuzu/civiclevy/pull/53
- Review and merge E3d: https://github.com/mtjikuzu/civiclevy/pull/54
- Review and merge E4a: https://github.com/mtjikuzu/civiclevy/pull/55
- Review and merge E4b: https://github.com/mtjikuzu/civiclevy/pull/56
- Review and merge E4c: https://github.com/mtjikuzu/civiclevy/pull/57
- Review and merge E4d: https://github.com/mtjikuzu/civiclevy/pull/58

Tests total: 12737 · events: 250 · heartbeats: 21
