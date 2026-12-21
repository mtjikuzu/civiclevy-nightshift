# civiclevy-nightshift

Night Shift is an unattended agent crew that builds CivicLevy (`~/work/civiclevy`, Go + PostgreSQL) overnight.
Each night it picks the next backlog item, has Tirion implement it with tests, verifies the worktree, and opens a pull request plus a morning report for a person to review.
**Nothing merges without that person.**

## How a night runs

For each cycle the crew appends the step outcome to the night log and checkpoints before moving on:

0. **Pick** — parses the backlog from the product specs (`specs/registry-build-pack.md` section 5 R items first, then `specs/roadmap-v1.2.md` extended backlog E0 to E12; stretch S/V items are excluded), skips items completed in `config/crew.json`, already shipped in the ledger, or blocked after two failures, and picks the first item whose dependencies are done.
1. **Plan** — turns the item into a Tirion task prompt in the style of `.ref/reg.md` using an Omega `runAgent` with DeepSeek via `chatCompletionsModel` and a per-run `spendBudget`; if the model is unavailable it falls back to the deterministic template.
2. **Build** — creates a fresh product worktree stacked on `origin/main` plus the crew's own unmerged `night/*` branches in shipment order, records the Tirion session id, then runs Tirion headless through Omega `CommandSubagentRunner`/`LocalSandbox` with an explicit env allowlist (`PATH`, `HOME`, `DEEPSEEK_API_KEY`, `COMMANDCODE_API_KEY`, `SONARQUBE_TOKEN`, `CIVICLEVY_TEST_DATABASE_URL`) and a timeout. Cost and outcome are read from the result file (`usage.turn.estimated_usd_micros`, `exit_classification`, `tools.calls`, `final_text`). Each Tirion run is capped at `tirionMaxModelRequests` model requests (default 250) with `--max-model-requests`, and a run stopped at the cap is recorded as `request_cap` and fails the attempt without a retry.
3. **Verify** — in the worktree: `gofmt -l .` empty, `go vet ./...`, `golangci-lint run` clean, race tests against the test database, per-package coverage 85% (90% for new packages), `go.mod`/`go.sum` unchanged unless the item allows it, applied migrations byte-identical to `origin/main`, no new `nolint` or `t.Skip`.
4. **Gate** — keep only if every check passes; otherwise one retry resumes the same Tirion session with the failure excerpts, verifies again, and on a second failure leaves the branch unpushed, records why and counts the item as failed once.
5. **Ship** — commits (item id and title, no co-author lines), pushes `night/<item-id-lowercase>`, opens one pull request with `gh pr create` (checking first for an existing open PR), and records the SonarQube Cloud quality gate result when available.
6. **Patrol** — when nothing is pickable or the nightly spend cap is reached, runs the product test suite on `origin/main`, records failures or flakes, fetches open SonarQube issues for main, logs a heartbeat line and sleeps until the next patrol (default 10 minutes) or clock-out.
7. **Report** — at clock-out writes `runs/<night-date>/report.md` and `runs/<night-date>/report.html` from the saved night log only: what went wrong first, items shipped with PR links and test counts, items rolled back and why, cost per item and total, time per item, patrol findings and a "Needs you" list. The report agent may add a numeral-free opening note; every number comes from the log.

## Crash recovery with Omega

One night is one Omega 1.4.2 workflow. [The graph](src/workflow.ts) uses `defineWorkflow`, one `toolStep` per operation and conditional edges. A superstep is one round of ready nodes. Exactly one tool runs at a time. The tool returns a redacted update to the `crew` state channel, then Omega checkpoints the round before starting the next one.

The graph discovers sibling branches, processes one catch-up at a time, then picks, plans, prepares the worktree and runs Tirion. Verification leads to a gate. The gate can send the same session back for one repair, roll back the item or allow shipment. A separate read records the shipment and its Sonar result. Polling can request up to two budgeted post-ship fixes. The loop returns to discovery for the next item or patrol. Clock-out leads to a Sonar refresh, summary and report.

### What survives a kill

- `state/crew.pid` excludes another crew or manual catch-up. The CLI replaces a dead process's pidfile. Restart with the same `npm start` command in the same checkout.
- `createWorkflowCheckpointer` writes synchronously through `SqliteWorkflowRunStore` to `state/omega.sqlite`. It retains the latest two checkpoints. The thread is `night-shift/<start-date>`. After midnight the scheduler also looks for an interrupted run started in the last 24 hours. A shift ending this morning stays closed until local noon, so another morning start reuses the result. The original deadline survives a restart. Calling `app.runWorkflow` with that thread and checkpointer resumes the same run. A completed thread returns its saved result.
- `setDefaultToolJournal` installs a process default backed by `SqliteOmegaDurableTaskJournalStore` in the same database. Omega skips completed supersteps. If the tool finished just before a crash but the checkpoint did not commit, Omega replays its saved result. If only the start was recorded, the tool's policy below decides whether it can run again.

| Tools | Recovery policy |
| --- | --- |
| Pick (including overlap), plan, verify, shipment receipt, check polling, rest and final Sonar refresh | `readOnly`. They inspect work or wait until a recorded time. Planning uses a tool-free, budgeted model call. An interrupted call can incur another charge. The audit log deduplicates repeated entries for the same step. |
| Sibling discovery and patrol | `idempotent`. Discovery refreshes refs and releases only matching reservations older than a closure. Patrol checks for its saved heartbeat and otherwise recreates its dedicated scratch worktree. |
| Catch-up, worktree and session preparation, Tirion build, gate, shipment, post-ship fix, summary and report write | No retry annotation. These can merge, change files or reservations, launch a paid worker, commit, push, open a pull request or publish output. A gate retry is a new checkpointed decision. Only that retry and deliberate fix rounds resume the Tirion session. |

For example, if the process dies while opening a pull request, the journal refuses to execute the shipment again. The workflow records `deferred` and `journalReplayBlocked` in `runs/<start-date>/events.jsonl`, keeps any uncertain migration number reserved, and continues with the next eligible item. The morning report lists it under **Needs you**. Inspect the worktree, remote branch and checks before releasing the reservation or retrying. Every shipment still checks the deterministic `night/<item-id-lowercase>` branch first. An open pull request is reused. An inconclusive lookup defers the item without consuming a failure.

An interrupted summary falls back to the deterministic report. If the report write itself is uncertain, the audit log records the deferral and the CLI exits nonzero. Keep the SQLite database and the run directory together. Omega owns progress, while the audit log supplies the shipment and spend ledger and report facts. Deploy between nights because the old JSON checkpoint is never imported.

## Starting a night

```bash
npm install          # dependencies are already pinned in package-lock.json
npm start            # runs until clock-out, then writes the report and exits 0
```

Clock-out comes from `NIGHT_UNTIL` (ISO time), for example `NIGHT_UNTIL=2025-05-02T06:00:00Z npm start`, or from `--hours <n>`, for example `npm start -- --hours 8`.
`DEEPSEEK_API_KEY`, `COMMANDCODE_API_KEY` and `SONARQUBE_TOKEN` come only from the environment (never written to logs, checkpoint or reports). `COMMANDCODE_API_KEY` is read by Tirion when its settings route a role to the Command Code provider profile. Tirion reads `SONARQUBE_TOKEN` for read-only SonarQube Cloud lookups via MCP. `GH_TOKEN`/`GITHUB_TOKEN` and `SONAR_TOKEN` are read by their tools the same way.

Dry-run mode previews the selected task, then simulates a night with that item, a virtual clock and fake command and Sonar responses. It reads the product specs when present and uses an example item if the files are absent. It spends nothing, makes no network requests and removes its temporary database, worktrees and reports on exit. The summary includes thread, run, superstep and checkpoint counts.

```bash
npm start -- --dry-run --hours 8
```

Configuration lives in committed `config/crew.json`: product repo path, worktree root (`~/night/worktrees`), completed item ids (including completed R and E items), DeepSeek models, nightly/per-run budgets (default $6 per night), timeouts, patrol interval and max item failures.

## Parallel day builds

Run these commands from the same Night Shift checkout as the night crew so both use the same `state/migrations.json` and budget log. Use `night/<lowercase-item-id>` or `crew/<lowercase-item-id>` for product branches targeting `main`.

1. Run `npm start -- overlap E12c E12d E12e` before dispatch. Run items with the same batch number in parallel and wait for each batch to merge before starting the next. In `config/crew.json`, list shared item IDs in `sharedInfrastructure` to build and land them alone first. Set `itemPaths` to expected file lists such as `{"E12c":["internal/registration/service.go"]}`. The planner checks `hotPaths` against those lists and backlog text, respects dependencies among candidates and isolates unknown scope.
2. At each start run `npm start -- reserve-migration E12c`. Put the printed five-digit prefix in the Tirion prompt and require exactly that prefix if a migration is needed. Repeating the command returns the same live reservation. On failure or rollback run `npm start -- release-migration E12c`.
3. After a sibling merges or closes run `npm start -- catch-up`. It releases finished reservations, merges `origin/main` into open crew branches in detached worktrees, verifies and pushes normally. A conflict or broken check allows one budgeted Tirion fix per branch head and main revision. Inspect `runs/<date>/report.md` for results. The night crew checks automatically at pick and during patrol. Manual catch-up uses the crew pidfile, so run it outside an active night.

## Outputs

- Night log: `runs/<night-date>/events.jsonl`
- Task and retry prompt files: `runs/<night-date>/tasks/`
- Tirion result files: `runs/<night-date>/results/`
- Morning report: `runs/<night-date>/report.md` and `report.html`
- Omega workflow checkpoints and tool journal in `state/omega.sqlite`
- Pidfile: `state/crew.pid`

## AI tools used

- **Tirion** writes the code and tests in the product worktree (`night/<item>` branch), supervised by Omega's CLI subagent runner.
- **Omega** (`@future-agi/omega-core`) orchestrates the night, persists workflow progress, runs the Plan and Report agents with a per-run spend budget and supervises the Tirion process.
- **DeepSeek** models (default `deepseek-v4-flash`, base URL `https://api.deepseek.com`) back the Omega agents through `chatCompletionsModel`.
- **Tirion's models:** build, plan, ask and utility roles run on DeepSeek V4.1 Flash through **Command Code** (`deepseek/deepseek-v4.1-flash`) since 20 December 2026; earlier nights used DeepSeek Flash through the DeepSeek API and, from 19 to 20 December, through Openference. Tirion's orchestrate role is configured for DeepSeek V4 Pro. Tirion reads SonarQube Cloud findings through a read-only MCP connection.
- **Firstmate**, an agent orchestrator running on Claude Code (Anthropic Claude), wrote the first version of this crew, schedules and watches the nights, reviews and merges pull requests, and drives daytime Tirion builds outside the crew.
- Tirion also wrote some crew fixes, such as the fixes from the second unattended trial.
- **Codex** workers (OpenAI `gpt-6.3-astra`), dispatched and reviewed by Firstmate, wrote later crew changes, including the crash-recoverable Omega workflow, parallel-build coordination, and the Command Code and SonarQube wiring.

## Tests and CI

```bash
npm run typecheck
npm run test:coverage
```

Tests use scripted or fake models and command runners. Recovery tests kill a local Node child process with SIGKILL, reopen real SQLite stores and resume with simulated product and network operations. Line coverage is enforced at 85% overall and per file under `src/` (except `src/main.ts` wiring), with `coverage/lcov.info` produced for SonarQube Cloud.

`.github/workflows/ci.yml` runs on pull requests and pushes to main: `npm ci --ignore-scripts`, `npm run typecheck`, `npm run test:coverage`, then the SonarQube Cloud scan with quality gate wait. Actions are pinned by commit sha; because `actions/setup-node`'s sha is not available locally, CI uses the Node 22 preinstalled on the GitHub-hosted runner.

## Deployment

`deploy/civiclevy-nightshift.service` is a system systemd unit (not installed by this repository). To install it:

```bash
sudo cp deploy/civiclevy-nightshift.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now civiclevy-nightshift.service
```

It runs as `User=night` / `Group=night` with `HOME=/home/night`, an explicit `PATH=/home/night/.local/bin:/usr/local/go/bin:/home/night/go/bin:/usr/local/bin:/usr/bin:/bin` so `tirion` and `golangci-lint` (`/home/night/.local/bin`), `go` and `gofmt` (`/usr/local/go/bin`) are found, `EnvironmentFile=/home/night/.config/nightwatch/deepseek.env`, optional `EnvironmentFile=-/home/night/.config/nightwatch/commandcode.env` and `EnvironmentFile=-/home/night/.config/nightwatch/sonarqube.env`, `ExecStart=/usr/bin/npm start`, `KillMode=control-group`, `Restart=on-failure` and `WantedBy=multi-user.target`.
