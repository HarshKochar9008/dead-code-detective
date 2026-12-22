# Implementation audit

Written 2026-12-18, against `main` at `7afe398` (23 commits). Inputs: every package's `src` and `test`, AGENTS.md,
docs/design.md, docs/plan.md, the README, CI, `sonar-project.properties`, and the checks below. The audit only reads; it
changed no code.

Statuses used below:

- **Done**: implemented and tested.
- **Partial**: part of it works, and the gap is named.
- **Missing**: no code.
- **Unproven**: the code exists but has never run against the real service.

A source file existing does not make anything Done.

## 0. Headline

The core is sound. Kill-safe Omega jobs, evidence-based confidence that a model can only lower, the Tirion Cleaner with
a strict change check, draft-only PRs with no merge path, and SonarQube's gate as the last word are all built and tested
with fakes. Real SIGKILLs are tested at every step.

The biggest risk is not code. **Nothing has run against a real repository, a real model, real Tirion or a real PR.**
There is no `data/` and no `runs/` folder, and `repos.json` still holds placeholders. The qualifying six-hour run has
not happened, and submissions close on 2026-12-23 at 23:59 IST.

The biggest product gaps:

1. **There is no Tirion repair loop.** A failed check or a Vortex issue ends the unit, and nothing goes back to Tirion.
2. **There is no SonarQube analysis before the draft PR**, except Vortex, which is not enabled for the organisation.
3. **Three of the six requested screens are missing:** Investigation Board, Agent Activity and Cleanup Workbench.
4. **The visual style contradicts the new brief.** It uses black and white, a glow honeycomb, a gun with sound, a dark
   theme and a three.js owl, where the brief asks for warm off-white and burnt orange.
5. **Three advertised finding types have no detector:** env, route and flag.

## 1. Checks run before any change

| Check | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm run lint` (with eslint-plugin-sonarjs, zero warnings) | Pass |
| `npm run coverage` | 1,506 tests in 55 files. Under heavy machine load, 14 failed, all with `TestTimeoutError`. On a quiet machine, all 9 affected files passed (325 of 325) |
| CI on `main` (GitHub Actions, last 5 runs) | All green, about 10 minutes each |
| SonarCloud gate, `HarshKochar9008_dead-code-detective` | **OK**: new coverage 95.3%, and 0 bugs, vulnerabilities, smells and hotspots |

### 1.1 Test stability

The suite has 1,506 tests, and a full run with coverage takes more than 10 minutes. The integrations tests alone take about 8.5 minutes.

The audit ran tests in five processes at once, with a load average of 44 to 125. Under that load, tests failed in
analysis, integrations, crew and web, all with 30 s timeouts. Every file re-run on its own passed. The failures were
timeouts, not wrong results, but **the suite is load-sensitive**. A slow CI runner or a demo laptop under load could
fail it. See roadmap item R-12.

## 2. Status by area

### 2.1 Omega: durable execution (`packages/crew`)

| Capability | Status | Where |
|---|---|---|
| `runWorkflow` with a thread id and a SQLite checkpointer | Done | jobs.ts:100-129, steps.ts:22-25 |
| Resume after SIGKILL, finished steps not repeated | Done: real child-process kills at every step of all three workflows | kill.test.ts, jobs.test.ts |
| Claim-refusal retry after a kill on wake | Done: every 2 s for up to 20 s | jobs.ts:99-140 |
| Parking for approval, using our own table (not `approvalStep`) | Done | cleanup.ts:127-134 |
| Drain on Ctrl+C, SIGTERM or the stop command | Done | cli.ts:94-104, shift.ts:116-119, 219-230 |
| Lock with pid and start time; heartbeat every 15 s; gap and resume events with downtime | Done | lock.ts, shift.ts:21-22, 135-171 |
| Idempotent push, adoption of an existing PR, deterministic event ids | Done | push.ts:56-73, cleanup.ts:197, repo.ts:348-355 |
| Bounded retries | Partial: 3 attempts waiting 2 s and 8 s; the plan's 30 s wait is missing; a retry writes no event | steps.ts:18, 118-136 |
| Blocked jobs retried once 30 minutes later | Done | queue.ts:11, 58-66 |
| Concurrency | **Sequential**: one job at a time across all repositories, which take turns | shift.ts:232-240, queue.ts:110-115 |
| Scheduled operation | Partial: shifts start by command or CLI; when idle, a check every 10 minutes; no time-of-day schedule | shift.ts:24, 273-283 |
| Stale-job recovery | Done for a killed process. **Bug:** a kill inside `queue.fail` between its three separate writes can leave a unit stuck as "working" | queue.ts:88-102 |
| The lock is released without checking who owns it | Weakness | lock.ts:93 |

How Omega is used: every step is a `toolStep`. `agentStep` is not used. The Investigator and the Auditor run as fresh
`createOmega().run(agent)` calls inside a tool step with no checkpointer (ask.ts:41-53). A kill during a model
conversation therefore repeats the whole conversation. That is safe because steps are repeatable, but it costs calls.
Model output is checked afterwards by separate steps (`check_opinion`, `check_audit`).

### 2.2 The six agents

| Agent | Model? | Status |
|---|---|---|
| Scout | No | Done for unused file, export, type and dependency, via knip. Env, route and flag are **missing** |
| Archaeologist | No | Done: TS `findReferences`, import index, namespace escape, entry points, whole-word text search |
| Investigator | Yes | Done; its tools are read-only and confined. Invalid output becomes `opinion = null`, which caps the finding at low. The design said invalid output is a failed attempt to retry, and the code does not retry |
| Cleaner | Tirion | Done, single pass. **No repair loop** |
| Test Engineer | No | Done: install, types, lint, tests and build, compared with the baseline; test counts parsed for vitest, jest, mocha and node:test |
| Auditor | Yes | Done: an invalid answer counts as a refusal |

Handoffs are Zod `strictObject`s, both between steps (steps.ts:138-146) and through app.sqlite rows.

### 2.3 Evidence and confidence (`packages/analysis`)

- **Confidence is deterministic, and a model can only lower it**: Done. `score` is pure, `lowest` starts at high and
  only goes down, and an opinion's cap and objections can only lower it (confidence.ts:87-138). Tested.
- **Uncertain state**: Done in effect. `dynamicReach`, unresolved string matches and a null opinion give `low`, and low
  needs approval before patching. There is no state named "uncertain"; low plays that part.
- **Dynamic references handled**:
  - computed `import()` and `require()`;
  - `import.meta.glob` and `require.context`;
  - string-literal lookups;
  - barrels;
  - namespace spreading or indexing;
  - `main`, `exports`, `bin` and `browser` entries;
  - workspace imports;
  - CommonJS.

  Fixtures for look-alike live code exist in `test/fixtures/look-alikes`.
- **Gaps where live code could be called dead**:
  - Only git-tracked files are analysed, so a use only from generated or untracked code is invisible.
  - Names built at runtime (`` `on${x}` ``) are not matched.
  - Mentions in comments and Markdown count as prose and do not lower confidence. The design says high needs zero
    text matches.
  - There is no handling of decorators or dependency-injection registries.
- **Divergence from the design, on the safe side**: exports of a published package are always kept, where the design
  says to cap them at medium.
- **Missing fields the new brief asks for**:
  - detection method;
  - config-reference warnings with locations (only a `dynamicReach` boolean);
  - test references as a list (only a `testOnly` boolean);
  - a separate investigator report and auditor objections (one `Opinion`);
  - the model id and raw model answers (kept only in Omega's step outputs);
  - retry history;
  - the re-traced evidence from the freshness check, which is never saved.
- **`saveUnit` overwrites the reviewed patch** after a repatch (cleanup.ts:242-261). The record of what was reviewed is
  lost.

### 2.4 Tirion (`packages/integrations/src/tirion.ts`)

- **Done**:
  - headless `--mode build --access workspace --shell-sandbox required --prompt-permission-mode fail-on-ask
    --no-subagents`, with a request cap and a timeout;
  - the prompt marks repository names as data;
  - the result file is parsed with Zod;
  - our code, not Tirion, commits.
- **Change check (Done)** (change.ts). It refuses:
  - files outside `allowedFiles`;
  - `.env*` and CI files;
  - other lockfiles;
  - symlinks, binary files and mode changes;
  - deleting a partly-dead file;
  - more than 10 net added lines;
  - a symbol that is still declared;
  - a diff over 1 MB.
- **Missing**: a repair loop. Failed checks, a Vortex issue or a refused change are never fed back to Tirion for a
  bounded correction. That is the integration loop the brief puts at the centre.
- **Missing**: a stored Tirion log or transcript. `Patch` keeps only `tirionSession`.
- **Weakness**: Tirion inherits the real `HOME` and relies on its own shell sandbox.
- **Unproven**: never run by the crew against a real repository. The README says the first 16 commits were built with
  Tirion; that is a different use.

### 2.5 SonarQube (`packages/integrations/src/sonar.ts`)

- **Done**: reads the gate for the PR through `qualitygates/project_status`. OK maps to passed and ERROR to failed.
  Anything else stays pending and then parks, and only "passed" marks a PR ready. **Pending or unavailable is never a
  pass.** Tested.
- **Partial**: analysis only happens after the draft PR. Vortex, which would analyse before it, is handled in code but
  not enabled for the organisation. The README says so.
- **Missing**: feeding SonarQube issues back to Tirion, and showing issue detail beyond the gate status.
- **Weakness**: the 15-minute "no analysis" clock uses the PR's `updated_at`, which comments reset.
- **Unproven**: no real PR has been analysed.

### 2.6 GitHub (`packages/integrations/src/github.ts`, `push.ts`)

- **Done**:
  - drafts only;
  - pushes only to `dead-code/*` branches, with force-with-lease against the head we last pushed;
  - the token is used only in a throwaway bare repository through `GIT_ASKPASS`;
  - PR adoption;
  - ready-for-review through GraphQL;
  - `no-merge.test.ts` fails the build if a merge call appears.
- **Limits**: the clone has no auth, so only public repositories work. Account connection uses a PAT; there is no OAuth
  or GitHub App.
- **Unproven**: no real PR opened.

### 2.7 Persistence (`packages/store`)

- **Done**:
  - SQLite in WAL mode with a busy timeout;
  - event id `UNIQUE` with `ON CONFLICT DO NOTHING`;
  - log files repaired from the database on boot;
  - first-decision-wins approvals.
- **Missing**: migrations. The schema is all `CREATE TABLE IF NOT EXISTS`, with no `user_version`. Rows are JSON
  checked with Zod `strictObject`, so a contract change can make old rows throw.
- **Missing**: indexes on units, findings and PRs, which are filtered with `json_extract` scans. They are fine at
  hackathon scale and grow with history: `/api/status` and the crew's 1 s poll read every row.
- **Partial**: transactions. They cover the lock, commands, making units and closing PRs. `queue.fail` is three
  separate writes, which causes the bug in §2.1.
- **Missing**: backup and recovery documentation.

### 2.8 API (`packages/api`)

- **Done**:
  - listens only on 127.0.0.1;
  - Host allowlist against DNS rebinding;
  - POSTs need a same-origin `Origin` and `application/json`, a CSRF defence without tokens;
  - strict CSP;
  - a 64 KB body limit;
  - secrets redacted in every response;
  - Zod validation on every input;
  - SSE that honours `Last-Event-ID`.
- **Missing for the brief**:
  - findings search and sort;
  - events filtered by type, agent or finding;
  - a shift list;
  - a unit detail with the Tirion log;
  - Markdown report export (the file exists but is not served);
  - repository onboarding (repositories come only from `repos.json`).
- **Inefficiency**: findings are filtered and paged in memory after loading every row (views.ts:117-119).

### 2.9 Dashboard (`packages/web`)

| Brief screen | Status |
|---|---|
| Command Centre | Done, close to the brief. **Bug:** "All findings: newest first" shows the oldest, because the store orders by rowid ascending (CommandCentre.tsx:324, repo.ts:168) |
| Investigation Board | **Missing**. Only 5 or 6 rows on the Command Centre |
| Finding Investigation | Partial. Missing: the source view, Tirion detail, and separate investigator and auditor sections |
| Agent Activity | **Missing**. Only an 8-row recent list; no timeline, gap, retry or checkpoint view |
| Cleanup Workbench | **Missing** |
| Morning Ledger | Partial, called "Morning Report". No Markdown export from the UI; strong honesty rules underneath |

- **States**: loading, error, stale data, crew down with the restart command, a fakes label and connection status.
  Done.
- **Accessibility**: sr-only labels, aria-live, focus-visible outlines and reduced motion. Missing: a skip link and
  `document.title` per route. No axe tests.
- **Style conflicts with the new brief**:
  - the accent is `#17171c`, with no burnt orange (tokens.css:7-23);
  - a `feGaussianBlur` glow honeycomb (ui.tsx:348-366);
  - the 007 gun mark with a gunshot mp3, muzzle flash and blur-out (shot.tsx);
  - a three.js robot owl and a tic-tac-toe gate on the landing page;
  - a radial gradient in dark mode;
  - rounded pills with shadows.

  The original design.md §10 already asked for off-white and burnt orange.
- **Missing**: e2e tests (Playwright). Design §11 required one path.

### 2.10 Security

| Control | Status |
|---|---|
| Isolated worktrees; the default branch is never pushed to | Done |
| No merge code | Done, and enforced by a test |
| Children get a minimal environment (PATH and CI only); tokens never reach them; fresh HOME for checks | Done |
| Process-group kill and timeouts (install 10 minutes, checks 15, Tirion configurable) | Done |
| Read tools refuse traversal, symlinks, `.git` and `.env*` | Done |
| Secret redaction in responses, logs and the report | Done |
| Repository install scripts | **They run, without `--ignore-scripts`**, as the user, with network access. Mitigated only by the `repos.json` allowlist |
| CPU, memory and disk limits | Missing (Linux-only stray-process cleanup through /proc) |
| "Production configuration" protection beyond `.env*` and CI | Missing; it is not defined |
| Changes to gitignored files are invisible to the change check | Low impact: they never reach the PR |

### 2.11 Scale and performance

- A cache of 2 projects, keyed by a fingerprint of every tracked file.
- **Not incremental**: any change rebuilds the whole LanguageService and the indexes.
- The text search is a regex pass over every file for each candidate. That is O(files × names) with no index.
- knip runs 3 times per commit.
- Every file's text is held in memory.
- No content-hash cache of analysis between commits.

This is acceptable for small and medium repositories and will be slow on large monorepos. It has never been measured.

### 2.12 Hackathon requirements

| Requirement | Status |
|---|---|
| 6 hours of real unattended running, with a timestamped log | **Not done**. Never run for real |
| Survives a kill; resumes without repeating | Done with fakes; real child-process tests |
| Main passes the SonarQube gate | Done (OK) |
| Tirion as the main build tool, documented | Done (README "Built with") |
| Demo video of 3 minutes or less, from real footage | Not done |
| Public repository, licence, no secrets committed | Licence done. History secret scan (plan Task 19, Step 3) not done |

## 3. Mocked or fake integrations

The fakes (`integrations/src/fakes.ts`, `crew/src/fake-crew.ts`) are used only in `--fakes` mode. That mode has its own
folders (`data-fakes/`, `runs-fakes/`) and labels every log line and screen. I found no path where a real run picks
up a fake.

`packages/*/src` contains no sample data. The mockups in `docs/mockups` contain sample data and are labelled as such.

## 4. Missing tests

- A kill inside `queue.fail`.
- Store migrations (none exist).
- Concurrent writes from the API and the crew beyond the lock.
- A gate status of WARN or NONE.
- Vortex with a partial scope.
- Env, route and flag detectors (none exist).
- Decorators and dependency injection.
- Generated or untracked files.
- Large-repository performance.
- An e2e browser path.
- Accessibility checks.
- A real-service integration suite, opt-in and keyed (none exists).

## 5. Docs drift

- **plan.md**: no box is ticked, though Tasks 1 to 15 are largely built.
- **design.md**:
  - §6 says published exports are capped at medium; the code keeps them.
  - §7 says retries wait 2, 8 and 30 s; the code waits 2 and 8.
  - §6 says invalid model output is a failed attempt; the code caps it at low.
- **README**: correct about being unproven.

## 6. Prioritised roadmap

The ordering rule is that **proof beats features**. Five days are left. The qualifying run and the demo are the only
items that cannot slip, and only a real run will show what is actually broken. Each item is test first, keeps `main`
green and the gate passing, and is one or a few commits.

### P0: make it real (Dec 18–19)

- **R-1. Real end-to-end trial.** One small public TypeScript repository that the owner owns, a real model, real
  Tirion, real GitHub and SonarCloud on that fork, with `SHIFT_HOURS=1` and low caps. Fix what breaks, with a test for
  each fix. Record the cost per finding.
- **R-2. Integration smoke suite, opt-in.** `npm run test:live` is skipped without keys. It covers one Tirion run on a
  fixture repository, one gate read, and one draft PR on a sandbox fork, so the "genuine integration tests" exist
  separately from the fakes.
- **R-3. Store safety.** Wrap `queue.fail` in one transaction, and test a kill inside it. Make the lock release check
  its owner. Add `user_version` and a migration runner, so later schema changes are safe.

### P1: the integration loop judges will look for (Dec 19–20)

- **R-4. Bounded Tirion repair loop.** After `validate` fails or Vortex reports issues, a `repair` step gives Tirion
  three things: the failing check's redacted, truncated tail, the Vortex issues, and the same `allowedFiles` contract.
  At most N attempts (default 2), each counted against `MAX_TIRION_RUNS`. Every attempt is stored with its diff and
  check results, and the change check runs again each time. A regression that remains after N attempts ends as
  `validation-failed`, as today. Kill tests cover a kill mid-repair.
- **R-5. Repair contract and Tirion record.** Store the contract (remove, mayChange, limits), the Tirion result JSON,
  the session id, the duration and the attempt number per run. Keep the reviewed patch instead of overwriting it.
- **R-6. Evidence completeness.** Add to the stored finding:
  - the detection method (which knip rule or detector);
  - dynamic and config warnings with locations;
  - test references as a list;
  - the model id and raw answers of the Investigator and Auditor, stored separately;
  - the re-traced evidence from the freshness check;
  - retry events (`step.retry`).

  All of it comes from existing data, with nothing invented.
- **R-7. The qualifying six-hour run (the night of Dec 20).** Run it after R-1 to R-5 land. Copy the log to
  `docs/evidence/`, unedited. If it falls short, run again on Dec 21.

### P2: the product surface (Dec 20–22)

- **R-8. Restyle to the brief.** Warm off-white, near-black text, a burnt-orange accent, green for verified and red for
  failed, thin rules. Drop the glow honeycomb, the gun and its sound, and the owl gate as the default entry; see the
  open questions. Keep the screen structure and states.
- **R-9. API additions.** Findings `q` and `sort` in SQL, with indexes on generated columns. Events filtered by `kind`,
  `agent` and `ref`. `GET /api/shifts`. `GET /api/units/:key` with Tirion attempts. `GET /api/shifts/:id/report.md`.
- **R-10. The three missing screens**, on the stored data only:
  - Investigation Board: table, filters, search and sort;
  - Agent Activity: timeline with gaps, retries, parks and checkpoints;
  - Cleanup Workbench: contract, attempts, diff, checks, gate, audit, approval and PR.

  Also finish Finding Investigation with the source excerpt and separate investigator and auditor sections. Add
  Markdown export to the Ledger. Fix the "newest first" bug.
- **R-11. One Playwright path with fakes**: start, kill, restart, see the gap, approve, read the ledger.

### P3: if time remains

- **R-12. Suite speed and stability.** Raise timeouts for the knip and worktree tests, or split a slow lane.
- **R-13. Scan configuration in `repos.json`**: extra ignores, entry points and `publicApi` globs, passed to knip and
  the confidence rules.
- **R-14. Safety hardening.**
  - Optional `installScripts: false` per repository.
  - Run checks under `prlimit` or `systemd-run --user` on Linux where available, and document it where not.
  - A declared list of production-config globs that the change check refuses.
- **R-15. Metrics view**, from events: time per investigation and repair, model calls, Tirion runs, repair success
  rate and validation failure rate.
- **R-16. Docs.** README, AGENTS.md, design and plan (tick the boxes), a security doc, troubleshooting, backup, and the
  demo script.
- **R-17. Env detector**, capped at medium, as plan Task 18 sets out. Routes and flags stay out of scope.

### Deliberately not doing

These would add risk without making the submission more trustworthy before Dec 23. The UI and docs will not claim any
of them.

- Concurrent jobs or workers.
- PostgreSQL.
- OAuth or a GitHub App flow (`GITHUB_TOKEN` stays).
- Private-repository cloning.
- Multi-user support.
- Route and flag detectors.
- An incremental LanguageService.

## 7. Open questions for the owner

1. **Visual identity.** The brief asks for burnt orange and no glow or decoration, and also says to keep the identity
   where possible. Should the 007 gun mark, the gunshot, the owl landing page and the dark theme go, stay as an
   optional extra, or stay as they are?
2. **Target repositories for R-1 and R-7.** Which public JS/TS repositories that you own or have forked, with passing
   tests? Each needs a SonarCloud project if PRs are to become ready.
3. **Model and budget.** Which `MODEL`, and what spending cap per night?
4. **Organisers.** Do idle time and a run with a restart count towards the 6 hours? (Still open from the plan.)
