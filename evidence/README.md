# Night run evidence

These are the unedited records the night crew wrote during the four scored nights, copied from the crew host after each run.

| Night (CAT) | Window | Pull requests shipped | Model spend |
|---|---|---|---|
| [18 Dec](runs/2026-12-18/report.md) | 01:00 to 07:10 | 21 (#38 to #58) | $4.41 |
| [19 Dec](runs/2026-12-19/report.md) | 01:00 to 07:04 | 18 (#62 to #79) | $2.38 |
| [20 Dec](runs/2026-12-20/report.md) | 01:00 to 07:11 | 6 (#87 to #92) | $5.69 |
| [21 Dec](runs/2026-12-21/report.md) | 01:00 to 07:00 | 0 (patrol only) | $0.0003 |

Each night folder holds:

- `events.jsonl`: the audit log, one line per workflow step, with timestamps, outcomes, test counts and cost.
- `report.md` and `report.html`: the morning report generated from that log.
- `tasks/`: the prompt given to Tirion for each build, retry and fix round (absent on the patrol-only night).
- `results/`: Tirion's result summary for each attempt.

[`plug-pull-1219.log`](plug-pull-1219.log) records the pull-the-plug test on 19 Dec: at 03:30 a systemd timer sent SIGKILL to every process in the running crew service.
The matching recovery is in `runs/2026-12-19/events.jsonl` from 03:26 to 03:31: the crew restarted, found its open pull request #70, reused it, confirmed CI and SonarQube and picked the next item.

Secrets never reach these files: the crew redacts its log output, and the copies were scanned for tokens before publishing.
