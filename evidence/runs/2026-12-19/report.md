# CivicLevy night report — 2026-12-19

> The overnight effort opened with a failed verification, while a set of changes was shipped and nothing was rolled back or blocked.

## What went wrong first

verify E2l failed

## Items shipped

- E1d: [https://github.com/mtjikuzu/civiclevy/pull/62](https://github.com/mtjikuzu/civiclevy/pull/62) — tests: 741 — cost: $0.0762 — time: 777s — SonarQube: OK
- E1e: [https://github.com/mtjikuzu/civiclevy/pull/63](https://github.com/mtjikuzu/civiclevy/pull/63) — tests: 754 — cost: $0.0918 — time: 845s — SonarQube: OK
- E2h: [https://github.com/mtjikuzu/civiclevy/pull/64](https://github.com/mtjikuzu/civiclevy/pull/64) — tests: 762 — cost: $0.0729 — time: 910s — SonarQube: OK
- E2i: [https://github.com/mtjikuzu/civiclevy/pull/65](https://github.com/mtjikuzu/civiclevy/pull/65) — tests: 769 — cost: $0.1503 — time: 1258s — SonarQube: OK
- E2j: [https://github.com/mtjikuzu/civiclevy/pull/66](https://github.com/mtjikuzu/civiclevy/pull/66) — tests: 778 — cost: $0.0790 — time: 840s — SonarQube: OK
- E2k: [https://github.com/mtjikuzu/civiclevy/pull/67](https://github.com/mtjikuzu/civiclevy/pull/67) — tests: 786 — cost: $0.1180 — time: 1040s — SonarQube: OK
- E2l: [https://github.com/mtjikuzu/civiclevy/pull/68](https://github.com/mtjikuzu/civiclevy/pull/68) — tests: 799 — cost: $0.0758 — time: 1082s — SonarQube: OK
- E2m: [https://github.com/mtjikuzu/civiclevy/pull/69](https://github.com/mtjikuzu/civiclevy/pull/69) — tests: 806 — cost: $0.2156 — time: 1389s — SonarQube: OK
- E3e: [https://github.com/mtjikuzu/civiclevy/pull/70](https://github.com/mtjikuzu/civiclevy/pull/70) — tests: 813 — cost: $0.1184 — time: 624s — SonarQube: OK
- E3e: [https://github.com/mtjikuzu/civiclevy/pull/70](https://github.com/mtjikuzu/civiclevy/pull/70) — tests: 813 — cost: $0.1184 — time: 624s — SonarQube: OK
- E3f: [https://github.com/mtjikuzu/civiclevy/pull/71](https://github.com/mtjikuzu/civiclevy/pull/71) — tests: 823 — cost: $0.1410 — time: 1138s — SonarQube: OK
- E3g: [https://github.com/mtjikuzu/civiclevy/pull/72](https://github.com/mtjikuzu/civiclevy/pull/72) — tests: 832 — cost: $0.0897 — time: 2004s — SonarQube: OK
- E3h: [https://github.com/mtjikuzu/civiclevy/pull/73](https://github.com/mtjikuzu/civiclevy/pull/73) — tests: 841 — cost: $0.1239 — time: 1337s — SonarQube: OK
- E3i: [https://github.com/mtjikuzu/civiclevy/pull/74](https://github.com/mtjikuzu/civiclevy/pull/74) — tests: 850 — cost: $0.0577 — time: 945s — SonarQube: OK
- E4e: [https://github.com/mtjikuzu/civiclevy/pull/75](https://github.com/mtjikuzu/civiclevy/pull/75) — tests: 863 — cost: $0.4013 — time: 3828s — SonarQube: OK
- E4f: [https://github.com/mtjikuzu/civiclevy/pull/76](https://github.com/mtjikuzu/civiclevy/pull/76) — tests: 871 — cost: $0.2349 — time: 1699s — SonarQube: OK
- E4g: [https://github.com/mtjikuzu/civiclevy/pull/77](https://github.com/mtjikuzu/civiclevy/pull/77) — tests: 882 — cost: $0.1043 — time: 1049s — SonarQube: OK
- E4h: [https://github.com/mtjikuzu/civiclevy/pull/78](https://github.com/mtjikuzu/civiclevy/pull/78) — tests: 886 — cost: $0.0959 — time: 1134s — SonarQube: OK
- E4i: [https://github.com/mtjikuzu/civiclevy/pull/79](https://github.com/mtjikuzu/civiclevy/pull/79) — tests: 894 — cost: $0.1301 — time: 1076s — SonarQube: OK

## Post-ship checks

- E3g fix round 1: ci_checks -> no_changes — cost: $0.0071 — failing checks: build: FAILURE
- E4e fix round 1: ci_and_sonar -> pushed — cost: $0.1724 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E4e fix round 2: ci_and_sonar -> pushed — cost: $0.0427 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E1d final gate: CI green; SonarQube OK; fix rounds 0
- E1e final gate: CI green; SonarQube OK; fix rounds 0
- E2h final gate: CI green; SonarQube OK; fix rounds 0
- E2i final gate: CI green; SonarQube OK; fix rounds 0
- E2j final gate: CI green; SonarQube OK; fix rounds 0
- E2k final gate: CI green; SonarQube OK; fix rounds 0
- E2l final gate: CI green; SonarQube OK; fix rounds 0
- E2m final gate: CI green; SonarQube OK; fix rounds 0
- E3e final gate: CI green; SonarQube OK; fix rounds 0
- E3f final gate: CI green; SonarQube OK; fix rounds 0
- E3g final gate: CI green; SonarQube OK; fix rounds 1
- E3h final gate: CI green; SonarQube OK; fix rounds 0
- E3i final gate: CI green; SonarQube OK; fix rounds 0
- E4e final gate: CI red; SonarQube ERROR; fix rounds 2 — failing checks: build: FAILURE, SonarCloud Code Analysis: FAILURE
- E4f final gate: CI green; SonarQube OK; fix rounds 0
- E4g final gate: CI green; SonarQube OK; fix rounds 0
- E4h final gate: CI green; SonarQube OK; fix rounds 0
- E4i final gate: CI green; SonarQube OK; fix rounds 0

## Items rolled back

None.

## Cost

| Item | Cost (USD) |
| --- | --- |
| E1d | $0.0762 |
| E1e | $0.0918 |
| E2h | $0.0729 |
| E2i | $0.1503 |
| E2j | $0.0790 |
| E2k | $0.1180 |
| E2l | $0.0758 |
| E2m | $0.2156 |
| E3e | $0.1184 |
| E3f | $0.1410 |
| E3g | $0.0897 |
| E3h | $0.1239 |
| E3i | $0.0577 |
| E4e | $0.4013 |
| E4f | $0.2349 |
| E4g | $0.1043 |
| E4h | $0.0959 |
| E4i | $0.1301 |

Total: $2.3771

## Time

| Item | Time (s) |
| --- | --- |
| E1d | 777 |
| E1e | 845 |
| E2h | 910 |
| E2i | 1258 |
| E2j | 840 |
| E2k | 1040 |
| E2l | 1082 |
| E2m | 1389 |
| E3e | 624 |
| E3f | 1138 |
| E3g | 2004 |
| E3h | 1337 |
| E3i | 945 |
| E4e | 3828 |
| E4f | 1699 |
| E4g | 1049 |
| E4h | 1134 |
| E4i | 1076 |

## Patrol findings

None.

## Needs you

- Review and merge E1d: https://github.com/mtjikuzu/civiclevy/pull/62
- Review and merge E1e: https://github.com/mtjikuzu/civiclevy/pull/63
- Review and merge E2h: https://github.com/mtjikuzu/civiclevy/pull/64
- Review and merge E2i: https://github.com/mtjikuzu/civiclevy/pull/65
- Review and merge E2j: https://github.com/mtjikuzu/civiclevy/pull/66
- Review and merge E2k: https://github.com/mtjikuzu/civiclevy/pull/67
- Review and merge E2l: https://github.com/mtjikuzu/civiclevy/pull/68
- Review and merge E2m: https://github.com/mtjikuzu/civiclevy/pull/69
- Review and merge E3e: https://github.com/mtjikuzu/civiclevy/pull/70
- Review and merge E3e: https://github.com/mtjikuzu/civiclevy/pull/70
- Review and merge E3f: https://github.com/mtjikuzu/civiclevy/pull/71
- Review and merge E3g: https://github.com/mtjikuzu/civiclevy/pull/72
- Review and merge E3h: https://github.com/mtjikuzu/civiclevy/pull/73
- Review and merge E3i: https://github.com/mtjikuzu/civiclevy/pull/74
- Review and merge E4e: https://github.com/mtjikuzu/civiclevy/pull/75
- Review and merge E4f: https://github.com/mtjikuzu/civiclevy/pull/76
- Review and merge E4g: https://github.com/mtjikuzu/civiclevy/pull/77
- Review and merge E4h: https://github.com/mtjikuzu/civiclevy/pull/78
- Review and merge E4i: https://github.com/mtjikuzu/civiclevy/pull/79
- CI checks for E4e are still red after 2 fix round(s): build: FAILURE, SonarCloud Code Analysis: FAILURE

Tests total: 15563 · events: 208 · heartbeats: 19
