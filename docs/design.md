# Dead Code Detective: design

Status: approved by the project owner on 2026-12-16. Section 7 updated the same day after testing Omega 1.4.1. Written 2026-12-16 (planning only; no project code exists yet).

Labels: **[Brief]** = from the project brief. **[Picked]** = chosen by the project owner. **[Rule]** = hackathon rule.
**[Call]** = the designer's proposal, open to correction.

## 1. Intent

An overnight crew of six agents finds dead code in a GitHub repository, proves it is dead, removes it in small
patches, validates each patch and opens pull requests. In the morning a developer reads one report and reviews
PRs. It survives being killed mid-job. [Brief]

It is an entry for WeMakeDevs Night Shift, and should also feel like a real developer product. [Brief]

## 2. Goals, non-goals, failure conditions

Goals
- At least 6 hours of real unattended running, with a timestamped log. [Brief, Rule]
- Kill the process at any point; on restart it continues from the last saved step and repeats no finished step. [Brief, Rule]
- Every finding carries evidence a sceptical reviewer can check. [Brief]
- The project's main branch passes the event's SonarQube quality gate. [Brief, Rule]

Non-goals
- A chat interface. [Brief]
- Merging PRs. [Brief]
- Languages other than JavaScript and TypeScript in the repositories being investigated. [Call]
- Multi-user accounts, hosting and billing. It runs locally for one user. [Call]

It has failed if
- it opens a PR that removes code that is in use;
- any log line or dashboard entry does not come from a real event;
- a restart repeats finished work or opens a duplicate PR.

## 3. Constraints

- Code, agents and the SonarQube project are created after 2026-12-17 00:01 IST. Submissions close 2026-12-23 23:59 IST. [Rule]
- Tirion is the main build tool. Other tools, including Claude Code, are listed in the README. [Rule]
- Public repository, open-source licence, no secrets committed, no employer code. [Rule]
- Node.js 22.18 or later. Install only `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`;
  never anything from the `@omega` scope. The Omega repo's examples import `@omega/core`; change that to
  `@future-agi/omega-core` when adapting them.
- Push to the GitHub account `HarshKochar9008`.
- Docker is not installed on the build machine, so Docker files are optional and come last. [Call]

## 4. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| A. All TypeScript: Omega crew, API, dashboard | Direct use of Omega checkpoints and the TypeScript compiler; drops the brief's Python requirement | **[Picked]** |
| B. Omega crew in Node, Python API and analysis | Keeps Python; second runtime and one more failure point | Rejected |
| C. Python drives an Omega server remotely | Closest to the brief; most moving parts, weakest recovery story | Rejected |

## 5. Structure

npm workspaces in one repository [Call]:

| Package | Job |
|---|---|
| `contracts` | Zod schemas and types shared by every package: findings, evidence, agent outputs, API |
| `analysis` | Finds candidates and evidence. Pure functions over a checked-out repo; no Omega, no network |
| `integrations` | GitHub, git worktrees, Tirion, SonarQube. Each behind an interface with a fake for tests |
| `crew` | Omega agents, the workflow, checkpoints, the shift loop. Long-running process |
| `store` | The app database and the `runs/` log files, shared by `crew` and `api` |
| `api` | Fastify HTTP API, bound to 127.0.0.1. Reads state, records commands, holds no agent logic |
| `web` | React, TypeScript, Tailwind dashboard |

The API and crew are separate processes sharing SQLite (WAL mode). "Start shift" writes a command the crew picks up.
Killing the crew therefore leaves the dashboard up, showing that the crew is down.

Storage
- `data/omega.sqlite`: Omega's `SqliteWorkflowRunStore`. Source of truth for progress.
- `data/app.sqlite`: repositories, shifts, findings, evidence, approvals, PRs, activity events. What the dashboard reads.
- `runs/<shift-id>/log.jsonl` and `log.txt`: timestamped, append-only, machine and human versions of the same events.
  These are the proof of the 6-hour run.

Ownership, so a crash cannot lose anything: [Call]
- Omega's database owns workflow progress and step outputs. Findings, evidence and PR rows in `app.sqlite` are copies
  and can be rebuilt from it.
- `app.sqlite` owns repositories, shifts, commands, approvals, rejections and activity events. An approval is committed
  there before its workflow is resumed, and on boot the crew applies any approval not yet acted on.

## 6. The crew

Agents exchange only schema-validated objects. Invalid output is a failed attempt, not something to interpret. [Brief]

| Agent | Does | Uses a model? | Output |
|---|---|---|---|
| Scout | Runs `knip` plus our own detectors at a pinned commit | No | `Candidate[]` |
| Archaeologist | TypeScript `findReferences`, import graph, then a whole-repo text search for dynamic or string use | No | `ReferenceReport` |
| Investigator | Checks config, tests, package entry points and git history; looks for reasons the code might be alive | Yes | `Verdict` |
| Cleaner | Runs **Tirion** headless in an isolated worktree to make the smallest removal | Yes (Tirion) | `Patch` |
| Test Engineer | Install, type-check, lint, test and build, compared with the same commands on the untouched commit | No | `ValidationReport` |
| Auditor | Reviews the diff against the evidence and checks SonarQube | Yes | `AuditDecision` |

### Confidence
Code computes the score from evidence rules. The model can lower it or raise objections; it can never raise it. [Call]

- **High**: zero references from the compiler and zero text matches outside the definition, not a public entry point,
  no dynamic import that could reach it, and the repository has tests that pass at baseline.
- **Medium**: no references, but something static analysis cannot rule out.
- **Low**: an unresolved reference or conflicting evidence. Never patched without approval.

Capped at medium, because callers may live outside the repo: API routes, feature flags, environment variables, and
exports of a published package. [Call]

Also medium: code used only by its own tests, where the patch removes those tests too and says so in the PR. Code used
only by other dead code is picked up by the next scan after the first removal merges; v1 does not chase clusters. [Call]

### Workflow
Three small workflows instead of one long one, so a bad finding cannot sink the shift and no run nears Omega's default
limit of 64 supersteps. [Call]

    1. Survey (once per repository and commit):  baseline checks -> scan -> candidates
    2. Investigate (once per finding):           trace references -> investigate -> verdict or "kept", with reason
    3. Clean up (once per cleanup unit):
         high    patch -> validate -> audit -> freshness check -> open PR -> confirm gate
         medium  patch -> validate -> audit -> wait for approval -> freshness check -> open PR -> confirm gate
         low     wait for approval -> patch -> validate -> audit -> freshness check -> open PR -> confirm gate

A **cleanup unit** is all findings of one confidence level in one file, or in one package manifest for dependencies.
One unit makes one PR, so ten unused exports in a file do not become ten conflicting PRs.

A unit waiting for approval parks and the crew moves on. The unattended run never stops to ask.

**Freshness check.** If the target's main branch has moved since validation, the crew traces references, patches and
validates again on the new commit before opening the PR. If the code is now in use, the unit is marked "kept".
Right before opening, if the branch has no PR yet and main has moved again, every finding is traced and scored once more,
and the PR opens unchanged only if all still hold; otherwise the unit is marked "kept".

**Baseline.** A check that already fails on the untouched commit makes that repository report-only: findings, no PRs.
A check that does not exist (no lint script, say) is recorded as "not available". No tests at all caps findings at medium.

**Open PR cap.** At most 10 open crew PRs per repository (configurable). Further units wait, and the report lists them.

### PR order and SonarQube
The brief wants PRs only after full validation, but SonarQube's pull request analysis needs a PR to exist. So: [Call]
1. Before any PR: type-check, lint, tests and build pass, the Auditor approves, and Tirion's own SonarQube check
   (Vortex) is clean where the organisation has it.
2. A **draft** PR opens and SonarQube analyses it.
3. Gate passes: the PR becomes ready for review. Gate fails: it stays draft, marked failed, and appears in the report.

If the target repository has no SonarQube project, its PRs stay draft and say "not analysed", never "passed". The crew
does not add CI or SonarQube configuration to a target; its owner sets that up beforehand. [Call]

PRs always go to the configured repository itself. For a fork, that is the fork, never the upstream project. [Call]

## 7. Persistence and recovery

Built on `app.runWorkflow` with a `threadId` and a SQLite checkpointer. Tested by killing real processes on Omega 1.4.1;
the observed behaviour is listed under "Omega Facts" in the plan. Two changes came out of that testing:
- Approvals are a tool that reads our own approvals table and parks the job. Omega's `approvalStep` is not used, because
  calling a parked job again with its original input counts as a rejection.
- The tool journal is not used. Every step is safe to repeat instead, as the table below shows.

- **Thread per workflow.** Thread id = `<workflow>:<repo>@<commit>:<key>`. Finding key = hash of type, path and symbol.
  Unit key = hash of path and confidence level. A rescan of the same commit finds the same threads.
- **Across shifts.** A new commit on main triggers a new survey. Rejecting a finding, or closing its PR unmerged,
  suppresses it until the flagged code itself changes. A later shift on an unchanged commit only finishes leftover work.
- **Checkpoint after every step**, written before the next step starts.
- **Always-on crew.** A shift is the window for starting new investigations. Approvals are handled whenever the crew is
  running, including the next morning.
- **On boot** the crew looks for a shift marked running, writes a `shift.resumed` event with the downtime, skips
  finished threads, resumes unfinished ones and leaves parked ones parked.
- **The interrupted step runs again.** Omega saves progress between steps, so every step must be safe to repeat:

| Step | Why repeating is safe |
|---|---|
| Scan, trace, validate | Read a pinned commit; a half-finished result is discarded |
| Patch | Worktree is deleted and recreated from the pinned commit first |
| Push branch | Fixed name `dead-code/<unit key>-<short commit>`; force-push only if the remote head is the commit the crew last pushed |
| Open PR | Looks for any PR from that branch first. Open: adopt it. Closed or merged: record that and stop |
| Log event | Event id derives from thread, step and attempt; duplicates are ignored |

- **Failures.** Infrastructure errors (network, rate limit, timeout) retry with backoff up to 3 attempts, then the
  finding is "blocked" and is tried once more later in the shift. A failing test is a result, not an error: never retried away.
- **Stop button** drains: the current step finishes, then the crew stops.
- **Pull the plug**: `npm run demo:pull-plug` sends a real SIGKILL to the crew during an active step. `npm run crew`
  restarts it. The README also explains doing this by hand, since judges will.

## 8. The six-hour shift

Shift length is configurable (default 7 hours) and covers one or more repositories. [Call]

Work comes from real investigation: several repositories, full validation per patch, and Tirion sessions. When the
queue empties early, the crew watches: every 10 minutes it checks for new commits, PR status and SonarQube results, and
logs each check. Idle time is logged as idle. No sleeps are added to pad a step.

The event does not say whether idle time, or a run with a restart in it, counts towards the 6 hours. So the plan is one
uninterrupted qualifying run with enough repositories to stay mostly busy, with the kill test recorded separately. Ask
the organisers to confirm.

Spending guard: maximum model calls and Tirion runs per shift. At the cap, model work stops, deterministic
work continues, and the report says the cap was reached.

## 9. Safety

- The target's main branch, `.env` files and production configuration are never modified. [Brief]
- No merge call exists anywhere in the code. [Brief]
- A patch touching files outside the finding's allowed list is rejected before validation. [Call]
- Investigating a repository runs its install scripts and tests, which is running its code. Only repositories on an
  explicit allowlist are accepted, and child processes get a minimal environment without our tokens. [Call]
- Repository text is untrusted. The Investigator and Auditor have read-only tools. The Cleaner can write only inside its
  own worktree. Pushing and opening PRs are fixed code steps that no model can call. [Call]
- Tirion runs with a timeout, a cap on model requests, and `--prompt-permission-mode fail-on-ask`.
- The GitHub token stays in the API and crew environment. The API rejects requests from other origins.

## 10. Dashboard

Five screens from the brief: Command Centre, Investigation Board, Finding Details, Agent Activity, Morning Report.

Visual direction [Brief]: warm off-white, near-black type, one burnt-orange accent, thin rules, monospace for technical
detail, little motion. No gradients, glows, robots, chat or heavily rounded cards.

- Live updates over server-sent events, from stored events only.
- Each interruption appears in Activity as a labelled gap: "Crew down 02:41 to 02:44, resumed at *validate*".
- The Morning Report leads with what needs a decision, then PRs, then what was kept and why. It is also saved to
  `runs/<shift-id>/report.md`. The event has a bonus prize for this report.
- Empty, loading, crew-down and error states are designed, not left blank.

## 11. Testing

- `analysis`: small fixture repos containing code that looks dead but is not (dynamic import, string lookup, re-export,
  config reference). Wrongly calling live code dead is the bug that matters most.
- `crew`: for every step, a real child process is killed with SIGKILL during it and restarted. Asserts that finished
  steps ran once, one PR exists, and the final result matches an uninterrupted run. Uses scripted models and fakes.
- `api`: contract tests. `web`: component tests and one Playwright path from start shift to report.
- Coverage reports go to SonarQube from the first commit. The stock "Sonar way" gate needs 80% coverage on new code;
  the event's own gate is not documented on its pages, so ask the organisers.

## 12. Build order

Each stage ends working, with the quality gate green.

1. Repo, workspaces, CI, SonarQube, one real Omega workflow saved to disk.
2. Full pipeline with fakes, plus the kill-and-restart tests.
3. Real analysis for unused exports, files and dependencies.
4. Tirion Cleaner, validation, GitHub PRs, SonarQube.
5. Plain working versions of Command Centre, approvals and Morning Report, then the **first overnight run, by the night
   of Dec 19**, with spare nights on Dec 20 and 21.
6. All five dashboard screens, to the full visual standard.
7. Detectors for environment variables, routes and feature flags.
8. README, demo video (3 minutes or less), feedback form. Dec 22, with Dec 23 spare.

If time runs short, cut in this order: Docker, feature flags, routes, environment variables. Never cut recovery tests.

## 13. Needed from the project owner

- Tirion installed and connected to a model provider.
- A SonarQube Cloud organisation.
- A model API key for the Investigator and Auditor (`vendor:model` in `.env`).
- `workflow` permission on the `HarshKochar9008` GitHub login.
- The repositories to investigate: JavaScript or TypeScript, owned by you or forked, with working tests.

## 14. Left to the builder

Library choices not named here, table layouts, prompt wording, exact score weights, component structure and typefaces,
within the rules above.
