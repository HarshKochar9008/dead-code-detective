# Dead Code Detective Implementation Plan

> **Executor: Tirion.** Work through one task at a time, in order. Read this file's Global Constraints and Omega Facts
> before every task. Write the failing test first, see it fail, implement, see it pass, then commit. Tick the box when done.
> Do not start the next task while a test or the quality gate is failing.

**Goal:** An overnight crew of six Omega agents that proves code is dead, removes it in small tested patches, opens draft
pull requests, survives being killed, and reports in the morning.

**Architecture:** npm workspaces. A long-running `crew` process runs three small Omega workflows (survey, investigate,
clean up), one thread per job, checkpointed in SQLite. A separate `api` process serves the dashboard from a second SQLite
file. Analysis is pure functions; GitHub, git, Tirion and SonarQube sit behind interfaces with fakes.

**Tech stack:** Node 22.18+, TypeScript 6.0.3, `@future-agi/omega-core|sdk|memory` 1.4.1, Zod 4, knip 6, Fastify 5, React 19,
Vite 8, Tailwind 4, Vitest 5, Playwright.

**Spec:** `docs/design.md` (copied from the planning folder in Task 1). Screens: `docs/mockups/*.png`.

## Global Constraints

- No project code before 2026-12-17 00:01 IST. Submissions close 2026-12-23 23:59 IST.
- Install Omega only as `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, exact version
  `1.4.1`. Never install anything from the `@omega` scope. Omega's examples import `@omega/core`; write `@future-agi/omega-core`.
- Pin `typescript` to `6.0.3`. Version 7 has no `createLanguageService`, which `analysis` needs.
- No code anywhere that merges a pull request or pushes to a target's default branch.
- Never modify a target's `.env*` files or production configuration.
- A model can lower confidence or object. It can never raise confidence.
- Tokens live in `.env` on the server side only. Never in the web bundle, logs, events or child process environments.
- Every log line and dashboard entry comes from a stored event. No sample data in `packages/`.
- Timestamps are ISO 8601 UTC in storage; the dashboard shows local time.
- Tests use fakes and scripted models. They need no keys and no network.
- 80% coverage or better on new code, zero new SonarQube issues.

## Omega Facts (tested on 1.4.1, 16 December)

These were observed by running the package, and some differ from what the docs suggest. Build to them.

1. `app.runWorkflow(workflow, input, { threadId, checkpointer, onEvent, drain })` saves every step to the store. Calling it
   again on the same thread after a SIGKILL continues at the step that was running. Finished steps do not rerun.
2. **Calling it on a finished thread runs everything again from the start.** Always check the state first (Task 4).
3. A killed run is stored with status `failed`, and its last checkpoint phase is `after_superstep`. A run that really
   failed has last phase `failed`. Calling a really-failed thread again restarts from the first step.
   So tools must not throw for expected problems: they return a result or park.
4. A tool parks its job with `workflowInterrupt(payload)`. The run returns `waiting`, with the payload at
   `output.waiting.input`. The next call reruns **only that tool, from the top**.
5. Do not use `approvalStep`. Calling a thread parked on one with the original input counts as a rejection. Use a tool that
   reads our own table: `while (!decision()) workflowInterrupt({ kind: "approval" })`. Waking it early just parks it again.
6. A kill at the moment a parked job wakes leaves a claim on it. The next call throws an error with code
   `workflow_run_claim_refused` until `claimLeaseMs` passes. The default is 5 minutes; we set `10_000` and retry.
7. `agentStep` reports success even when the model's output does not match its schema. Always follow it with a checking tool.
8. `drain` (an AbortSignal) lets the current step finish, then returns `waiting` with `output.waiting.kind` `"breakpoint"`.
9. Branches may rejoin at one step: `workflowEdge(a, b, { condition: { path: "output.content.x", equals: "y" } })`. Tool
   results sit under `content`.
10. Omega warns `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` once per process. Expected: we make every step repeatable instead.

## Review Focus

Inputs most likely to bite, each pinned by a test in the task named:

- A name used only through a string (`registry["fooBar"]`) must not be rated high. Task 7.
- A target repo whose install or tests hang must time out and park, not stall the night. Task 9.
- The laptop sleeps mid-shift: on waking, the log shows the gap and work continues. Task 6.
- Approve and reject clicked in two tabs: the first decision wins and the second is told so. Task 3.
- A person pushes a commit to a crew branch: the crew never overwrites it. Task 11.

## File map

| Path | Holds |
|---|---|
| `packages/contracts/src/` | `schemas.ts`, `keys.ts` |
| `packages/store/src/` | `db.ts`, `repo.ts` (queries), `events.ts` (event writer and `runs/` files) |
| `packages/analysis/src/` | `candidates.ts`, `references.ts`, `confidence.ts`, `detectors/*.ts` |
| `packages/integrations/src/` | `exec.ts`, `worktree.ts`, `checks.ts`, `tirion.ts`, `github.ts`, `sonar.ts`, `fakes.ts` |
| `packages/crew/src/` | `jobs.ts`, `workflows/{survey,investigate,cleanup}.ts`, `agents.ts`, `shift.ts`, `report.ts`, `main.ts` |
| `packages/api/src/` | `server.ts`, `routes.ts` |
| `packages/web/src/` | `screens/*.tsx`, `ui/*.tsx`, `api.ts`, `tokens.css` |

`store` is an addition to the design's package list: the crew and the API both need it.

---

## Before midnight: owner checklist

- [ ] Register for the hackathon.
- [ ] In Tirion, connect a model provider, then run `tirion doctor`. (0.5.0 is installed; SonarQube is still disabled.)
- [ ] Create the SonarQube Cloud organisation. Not the project.
- [ ] `gh auth refresh -h github.com -s workflow` for `HarshKochar9008`, after `gh auth switch -u HarshKochar9008`.
- [ ] Have a model API key ready, and a nightly spending limit in mind.
- [ ] Pick 2 or 3 target repos: JavaScript or TypeScript, yours or forks, tests passing, not your employer's.
- [ ] Ask the organisers: which quality gate is the event's? Does idle time count towards 6 hours? Does a run with a restart?

---

## Day 1, Dec 17: a crew that survives being killed

### Task 1: Repository with a passing quality gate

**Files:** Create `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `eslint.config.js`, `.gitignore`, `.env.example`,
`LICENSE` (Apache-2.0), `README.md`, `AGENTS.md`, `sonar-project.properties`, `.github/workflows/ci.yml`,
`packages/contracts/{package.json,src/keys.ts,test/keys.test.ts}`, `docs/{design.md,plan.md,mockups/}`.

**Produces:** `findingKey(type: string, path: string, symbol: string): string` and
`unitKey(path: string, confidence: string): string`, both the first 12 hex characters of SHA-256 over the parts joined with `\0`.

- [ ] **Step 1:** After 00:01 IST, create the public repo `HarshKochar9008/dead-code-detective`. Set the repo's git `user.name` and
  `user.email` to the identity you want public. Copy the design, this plan and the mockups into `docs/`.
- [ ] **Step 2:** Root scripts: `build` (`tsc -b`), `typecheck`, `lint`, `test` (`vitest run`), `coverage` (lcov to `coverage/lcov.info`),
  `crew`, `api`, `web`, `start` (all three). Dependencies use exact versions. `.gitignore` covers `.env`, `data/`, `runs/`, `coverage/`.
- [ ] **Step 3:** `.env.example`, with a comment per line: `GITHUB_TOKEN`, `MODEL` (`vendor:model`), the vendor's key, `SONAR_TOKEN`,
  `SONAR_ORG`, `TIRION_VORTEX_*`, `SHIFT_HOURS=7`, `MAX_MODEL_CALLS=400`, `MAX_TIRION_RUNS=40`, `MAX_OPEN_PRS=10`, `API_PORT=4310`.
- [ ] **Step 4:** `AGENTS.md`: the Global Constraints and Omega Facts above, so Tirion reads them every session.
- [ ] **Step 5:** Write the failing test.

```ts
expect(findingKey("unused-export", "src/a.ts", "foo")).toMatch(/^[0-9a-f]{12}$/);
expect(findingKey("unused-export", "src/a.ts", "foo")).toBe(findingKey("unused-export", "src/a.ts", "foo"));
expect(findingKey("x", "ab", "c")).not.toBe(findingKey("x", "a", "bc"));
```

- [ ] **Step 6:** Implement, then `npm test`. Expected: PASS.
- [ ] **Step 7:** Create the SonarQube Cloud project, apply the event's gate, and turn **Automatic Analysis off** (it cannot read
  coverage and conflicts with CI analysis). CI on push and PR: `npm ci`, typecheck, lint, coverage, Sonar scan with
  `sonar.qualitygate.wait=true`. Store `SONAR_TOKEN` as a GitHub secret. Pin actions to commit SHAs.
- [ ] **Step 8:** Connect Tirion: `/config vortex`, then `tirion vortex status` exits 0. If the organisation does not offer Vortex, note it
  in the README and carry on.
- [ ] **Step 9:** Commit and push. Expected: CI green, gate "Passed" on main.

### Task 2: Contracts

**Files:** Create `packages/contracts/src/schemas.ts`, `test/schemas.test.ts`.

**Produces** (Zod schemas with inferred types of the same name):

```ts
FindingType = "unused-file"|"unused-export"|"unused-dependency"|"unused-env"|"unreachable-route"|"abandoned-flag"
Confidence = "high"|"medium"|"low"
Agent = "scout"|"archaeologist"|"investigator"|"cleaner"|"test-engineer"|"auditor"|"system"
Ref = { path: string; line: number; text: string }
Candidate = { key: string; type: FindingType; path: string; symbol: string; line?: number; detail: string }
ReferenceReport = { key: string; compilerRefs: Ref[]; textMatches: Ref[]; testOnly: boolean; dynamicReach: boolean;
  entryPoint: boolean; unresolved: Ref[] }
Opinion = { summary: string; objections: string[]; cap: Confidence | null }
Verdict = { key: string; status: "dead"|"kept"; confidence: Confidence | null; reasons: string[] }
CheckResult = { name: "install"|"types"|"lint"|"tests"|"build"; status: "pass"|"fail"|"not-available"; tests?: number;
  ms: number; tail: string }
ValidationReport = { ok: boolean; baseline: CheckResult[]; after: CheckResult[] }
Patch = { unitKey: string; branch: string; baseCommit: string; commit: string; files: string[]; diff: string;
  added: number; removed: number; tirionSession: string; vortex: "clean"|"issues"|"not-available" }
AuditDecision = { approved: boolean; reasons: string[] }
GateStatus = "passed"|"failed"|"pending"|"not-analysed"
ActivityEvent = { id: string; ts: string; shiftId: string; repo?: string; agent: Agent; kind: string; message: string;
  ref?: string; threadId?: string }
```

- [ ] **Step 1:** Failing tests: each schema accepts one valid object; `Verdict` rejects `{status:"dead", confidence:null}`; `Ref` rejects `line: 0`;
  objects with unknown keys are rejected.
- [ ] **Step 2:** Implement with `z.strictObject`. Run `npm test`. Expected: PASS. Commit.

### Task 3: Store, approvals and the run log

**Files:** Create `packages/store/src/{db,repo,events}.ts` and tests.

**Produces:**

```ts
openStore(dir: string): Store                                  // dir/app.sqlite via node:sqlite, WAL, busy timeout 5000
store.createShift(x: { id: string; repos: string[]; startedAt: string; endsAt: string }): void
store.activeShift(): Shift | undefined;  store.endShift(id: string, at: string): void
store.enqueueCommand(kind: "start"|"stop", payload: object): void;  store.takeCommand(): Command | undefined
store.upsertFinding(f: FindingRow): void;  store.findings(filter?: { type?: FindingType; confidence?: Confidence }): FindingRow[]
store.decide(unitKey: string, decision: "approved"|"rejected", at: string): { applied: boolean; current: "approved"|"rejected" }
store.decision(unitKey: string): "approved"|"rejected"|undefined
store.suppress(findingKey: string, codeHash: string): void;  store.isSuppressed(findingKey: string, codeHash: string): boolean
store.upsertPr(p: PrRow): void;  store.heartbeat(at: string): void;  store.lastHeartbeat(): string | undefined
store.countUse(shiftId: string, kind: "model"|"tirion"): number // increments, returns the new total
createEventLog(store: Store, runsDir: string): { emit(e: ActivityEvent): void }
```

- [ ] **Step 1:** Failing tests:

```ts
expect(store.decide("u1", "approved", t)).toEqual({ applied: true, current: "approved" });
expect(store.decide("u1", "rejected", t)).toEqual({ applied: false, current: "approved" });  // two tabs: first wins
log.emit(e); log.emit(e);
expect(store.events("s1")).toHaveLength(1);                     // same id is ignored
expect(readLines("runs/s1/log.jsonl")).toHaveLength(1);
expect(readLines("runs/s1/log.txt")[0]).toMatch(/^\d{4}-\d\d-\d\dT.*Z  scout /);
expect(store.isSuppressed("k", "hash1")).toBe(true); expect(store.isSuppressed("k", "hash2")).toBe(false);
```

  Also: an event message containing the value of `GITHUB_TOKEN`, `SONAR_TOKEN` or the model key is stored as `[redacted]`.
- [ ] **Step 2:** Implement. `emit` inserts the row and appends both files only if the insert was new. On open, replay rows missing from the
  files, so a crash between the two leaves no hole.
- [ ] **Step 3:** `npm test`. Expected: PASS. Commit.

### Task 4: Job runner over Omega

The most important task. Everything else trusts it.

**Files:** Create `packages/crew/src/jobs.ts`, `test/jobs.test.ts`, `test/fixtures/job-child.ts`.

**Produces:**

```ts
type JobState = "new"|"interrupted"|"paused"|"parked-approval"|"parked-blocked"|"finished"|"failed"
openJobs(dir: string): Promise<Jobs>                            // dir/omega.sqlite, claimLeaseMs 10_000
jobs.state(threadId: string): Promise<JobState>
jobs.run(job: { threadId: string; workflow: OmegaWorkflow; input: JsonObject; app: OmegaApp; drain?: AbortSignal;
  onEvent?: AgentWorkflowStreamEventHandler; wake?: boolean }): Promise<JobState>
park(kind: "approval"|"blocked", reason: string): void          // wraps workflowInterrupt
```

State, from the thread's newest record (`store.listByThread(id, { limit: 1 })`):

| Record | State |
|---|---|
| none | `new` |
| `succeeded` | `finished` |
| `waiting`, `output.waiting.kind` is `"breakpoint"` | `paused` |
| `waiting`, `output.waiting.input.kind` is `"approval"` / `"blocked"` | `parked-approval` / `parked-blocked` |
| `failed`, last checkpoint phase is not `"failed"` | `interrupted` |
| anything else | `failed` |

`run` calls Omega only for `new`, `interrupted` and `paused`, or for a parked job when `wake` is true. Otherwise it returns the state
untouched. On `workflow_run_claim_refused` it waits 2 seconds and retries, for at most 20 seconds.

- [ ] **Step 1:** Failing tests. `job-child.ts` runs a three-tool workflow (`one`, `two`, `three`) that appends each tool call to a file, and
  hangs in the tool named by an argument. Tests start it as a real child process.

```ts
// killed with SIGKILL inside "two", then run again
expect(calls()).toEqual(["one", "two", "two", "three"]);
// run again after finishing
expect(await run()).toBe("finished"); expect(calls()).toHaveLength(4);
// parked for approval: calling without wake does nothing, waking with no decision parks again, then approve
expect(await run()).toBe("parked-approval"); expect(await run({ wake: true })).toBe("parked-approval");
decide("approved"); expect(await run({ wake: true })).toBe("finished");
// SIGKILL on the first checkpoint after waking, then run again: finishes within 20 s, each finished tool ran once
// drain during "one": state "paused"; run again: "two" and "three" run once, "one" does not repeat
```

- [ ] **Step 2:** Implement. Run the tests 10 times in a row. Expected: PASS every time. Commit.

### Task 5: The three workflows, with fakes

**Files:** Create `packages/crew/src/workflows/{survey,investigate,cleanup}.ts`, `packages/integrations/src/{types,fakes}.ts`, tests.

**Produces:**

```ts
interface Deps { scan(repo, commit): Promise<Candidate[]>; references(repo, commit, c: Candidate): Promise<ReferenceReport>;
  score(r: ReferenceReport, c: Candidate, o: Opinion | null, ctx: { hasTests: boolean }): Verdict;
  baseline(repo, commit): Promise<CheckResult[]>; patch(unit: Unit): Promise<Patch>; validate(p: Patch): Promise<ValidationReport>;
  openPr(p: Patch, body: string): Promise<{ number: number; url: string; state: "open"|"closed"|"merged" }>;
  gate(pr: number): Promise<GateStatus>; markReady(pr: number): Promise<void>; headOfMain(repo): Promise<string>;
  decision(unitKey: string): "approved"|"rejected"|undefined; save: Store }
Unit = { key: string; repo: string; commit: string; path: string; confidence: Confidence; findings: Candidate[] }
surveyWorkflow(d: Deps), investigateWorkflow(d: Deps), cleanupWorkflow(d: Deps, confidence: Confidence): OmegaWorkflow
threadId(kind: "survey"|"investigate"|"cleanup", repo: string, commit: string, key?: string): string
class InfraError extends Error                                   // network, rate limit, timeout
```

Steps, in order. Every tool has `annotations: { idempotent: true }`:

- survey: `baseline`, `scan`, `record`
- investigate: `references`, `opinion` (agent), `check_opinion`, `score`, `record`
- cleanup high: `patch`, `validate`, `audit` (agent), `check_audit`, `freshness`, `repatch`, `revalidate`, `open_pr`, `confirm_gate`, `record`
- cleanup medium: as high, with `await_approval` between `check_audit` and `freshness`
- cleanup low: `await_approval` first, then as high
- A failed validation, refused audit or rejection goes straight to `record` with the reason.

- [ ] **Step 1:** Failing tests with fakes and `scriptedModel` from `@future-agi/omega-core/testing`:
  - high: ends with one PR, marked ready after gate `passed`
  - gate `failed` or `not-analysed`: PR stays draft, `markReady` never called
  - medium: no PR until approved; rejected: no PR, and the finding is suppressed
  - low: `patch` not called before approval
  - validation `ok: false`: no PR, outcome `validation-failed`
  - unparseable opinion: confidence is `low`. Unparseable audit: refused
  - `freshness`: main moved and the code is now referenced: outcome `kept`, no PR. Main moved, still dead: patch and validate run again on the new commit
  - tool throws `InfraError` 3 times: `parked-blocked`; after waking and succeeding, earlier steps ran once
  - fourth failure after one wake: outcome `blocked`, job finished
  - `gate` returns `pending`: polls every 30 s for 20 minutes, then parks as blocked
- [ ] **Step 2:** Implement. A shared helper retries `InfraError` 3 times (2 s, 8 s, 30 s) then parks. Any other error becomes a recorded
  `error` outcome, so the workflow itself never throws (Omega Fact 3). Delays are injected, so tests do not wait.
- [ ] **Step 3:** `npm test`. Expected: PASS. Commit.

### Task 6: The shift loop

**Files:** Create `packages/crew/src/{shift,main}.ts`, `scripts/pull-plug.ts`, `test/{shift,kill}.test.ts`.

**Produces:** `runCrew(o: { dataDir: string; runsDir: string; deps: Deps; now?: () => Date; signal?: AbortSignal }): Promise<void>`; npm scripts
`crew` and `demo:pull-plug`.

Loop: take commands; during a shift, survey each repo, investigate each candidate, group dead findings into units, clean each unit; wake
decided approvals at any time, shift or not; wake blocked jobs once, 30 minutes later. One job at a time. With nothing to do, check
for new commits, PR state and gates every 10 minutes, and emit an `idle` event each time.

- [ ] **Step 1:** Failing tests:
  - `kill.test.ts`: for **every** step of all three workflows, start the crew as a child with fakes, SIGKILL it inside that step, restart, let it
    finish. Assert: each finished step ran once, the interrupted step twice, exactly one PR per unit, and final findings equal an
    uninterrupted run's
  - On boot with a running shift: one `shift.resumed` event with `downtimeMs`, measured from the last heartbeat
  - Heartbeat gap over 90 seconds in a live process: a `crew.gap` event, then work continues (laptop sleep)
  - A second crew on the same data folder exits with code 1 and "Another crew is already running"; a lock left by a dead process is taken over
  - `stop` command: current step finishes, then no new step starts
  - Model cap reached: no more model or Tirion steps start, a `budget.reached` event is emitted once, surveys continue
  - 11 units, cap 10: the eleventh waits, and is picked up when a PR closes
  - Same commit, next shift: nothing repeats. New commit: new survey. Suppressed finding with unchanged code: not reported
- [ ] **Step 2:** Implement. Heartbeat every 15 s. `demo:pull-plug` reads the crew's pid from the lock file, prints the running step, and
  sends SIGKILL; if no step is running it waits up to 10 s for the next one, then refuses.
- [ ] **Step 3:** `npm test`, then by hand: start the crew with fakes, `npm run demo:pull-plug`, `npm run crew`. Expected: the log shows the gap and
  the resume. Commit and push. Gate green.

---

## Day 2, Dec 18: real evidence, real patches

### Task 7: Candidates and references

**Files:** Create `packages/analysis/src/{candidates,references}.ts`, fixtures in `packages/analysis/test/fixtures/`, tests.

**Produces:** `findCandidates(root: string): Promise<Candidate[]>` (unused files, exports and dependencies from `knip --reporter json`, run
from our own install) and `traceReferences(root: string, c: Candidate): Promise<ReferenceReport>`.

- [ ] **Step 1:** Build a fixture repo with one truly dead file, export and dependency, plus look-alikes that are alive: used by `registry["fooBar"]`, by
  `import("./plugins/" + name)`, through a re-export, from `package.json` `exports` or `bin`, from a config file, in JSX, and by a
  dependency named only in an npm script.
- [ ] **Step 2:** Failing tests, one per look-alike:

```ts
expect((await trace("deadFn")).compilerRefs).toEqual([]);
expect((await trace("fooBar")).textMatches).toHaveLength(1);    // string use is seen
expect((await trace("pluginA")).dynamicReach).toBe(true);
expect((await trace("publicApi")).entryPoint).toBe(true);
expect((await trace("onlyTested")).testOnly).toBe(true);
```

- [ ] **Step 3:** Implement. References: TypeScript `createLanguageService` and `findReferences`, leaving out the definition itself. Text search: whole word,
  over tracked files (`git ls-files`), skipping lockfiles and the definition; matches the compiler did not explain go in `unresolved`.
  Dynamic reach: an `import()` or `require()` with a non-literal argument whose fixed prefix covers the file.
- [ ] **Step 4:** Run. Expected: PASS. Then run it on one target repo and check 10 results by hand. Commit.

### Task 8: Confidence

**Files:** Create `packages/analysis/src/confidence.ts`, test.

**Produces:** `score(r: ReferenceReport, c: Candidate, o: Opinion | null, ctx: { hasTests: boolean }): Verdict`

Rules, first match wins: real compiler reference outside tests: `kept`. Entry point: `kept`. Anything `unresolved`, or `dynamicReach`: `low`. `o` is null:
`low`. `testOnly`, no tests, or type in `unused-env`, `unreachable-route`, `abandoned-flag`: `medium`. Otherwise `high`. Then apply
`o.cap` if lower; with any objection, `high` becomes `medium`.

- [ ] **Step 1:** Failing table test: one row per rule, plus `cap: "high"` on a `low` finding stays `low`.
- [ ] **Step 2:** Implement, run, expected PASS. Commit.

### Task 9: Commands, worktrees and checks

**Files:** Create `packages/integrations/src/{exec,worktree,checks}.ts`, tests.

**Produces:**

```ts
exec(cmd: string, args: string[], o: { cwd: string; timeoutMs: number; env?: Record<string,string> }): Promise<{ code: number; out: string; timedOut: boolean }>
freshWorktree(repo: string, commit: string, name: string): Promise<string>   // deletes and recreates
runChecks(dir: string): Promise<CheckResult[]>;  compare(baseline: CheckResult[], after: CheckResult[]): ValidationReport
```

- [ ] **Step 1:** Failing tests: a child sees `PATH`, `HOME`, `CI=1` and nothing else (set `GITHUB_TOKEN` in the parent and assert it is absent); a hanging command and its
  grandchildren are dead after the timeout; a missing `lint` script gives `not-available`; a failing test gives `fail`; `freshWorktree` twice gives a clean tree;
  `compare` is not ok if any check that passed now fails, or if the test count drops by more than the tests the patch removed.
- [ ] **Step 2:** Implement. No shell strings. Children run in their own process group, and the whole group is killed on timeout. `HOME` is an empty folder
  under `data/`, so targets cannot read your real config. Package manager comes from the lockfile. Timeouts: install 10 min, each check 15 min; a timeout is an
  `InfraError`. A repository is accepted only if listed in `repos.json`.
- [ ] **Step 3:** Run. Expected: PASS. Commit.

### Task 10: Cleaner, using Tirion

**Files:** Create `packages/integrations/src/tirion.ts`, `test/fixtures/fake-tirion.mjs`, test.

**Produces:** `cleanWithTirion(unit: Unit, o: { worktree: string; bin?: string }): Promise<Patch>`; `allowedFiles(unit: Unit, refs: ReferenceReport[]): string[]`

Run through Omega's `CommandSubagentRunner` and `createShellSubagentProfile`, as in Omega cookbook 52:

```
tirion --prompt - --cd <worktree> --mode build --access workspace --shell-sandbox required
  --prompt-permission-mode fail-on-ask --no-subagents --max-model-requests 25 --timeout 600
  --format result-json --result-file <data>/tirion/<unitKey>.json
```

The prompt names each symbol and file, the allowed files, and: remove only these, plus imports and tests left unused by it; change nothing else; do
not commit.

- [ ] **Step 1:** Failing tests with the fake binary: a good edit gives a `Patch` with correct added and removed counts; an edit outside `allowedFiles` is refused; no edit is
  refused; exit 75 and exit 143 are `InfraError`; other non-zero exits are refused with the reason; `vortex` is `clean`, `issues` or `not-available` from the
  result file; the profile's `env` holds Tirion's own variables but not `GITHUB_TOKEN`.
- [ ] **Step 2:** Implement. Start from `freshWorktree`. Our code, not Tirion, commits to `dead-code/<unit key>-<7-character commit>`.
- [ ] **Step 3:** Run. Expected: PASS. Then one real run on the fixture repo: the diff removes only the dead export. Commit.

### Task 11: GitHub and SonarQube

**Files:** Create `packages/integrations/src/{github,sonar}.ts`, tests.

**Produces:** `openPr`, `markReady`, `headOfMain` and `gate` with the `Deps` signatures, plus `listRepos()` and `listBranches(repo)`.

- [ ] **Step 1:** Failing tests against a local HTTP fake and a local bare git remote: calling `openPr` twice creates one PR; an existing closed or merged PR is returned,
  not reopened; the PR is a draft and its body lists the evidence; **if the remote branch head is not the commit the crew last pushed, refuse to push**; pushing to the
  default branch throws before any network call; 403 rate limit, 429 and 5xx are `InfraError`; for a fork, the PR's base repo is the fork; `gate` maps `OK`,
  `ERROR`, no analysis yet and no project to the four statuses.
- [ ] **Step 2:** Implement. Octokit for REST, GraphQL `markPullRequestReadyForReview` for ready, `--force-with-lease=<branch>:<last pushed sha>` for pushes,
  `GET /api/qualitygates/project_status?projectKey&pullRequest` for the gate. Pass the token to git through `GIT_ASKPASS`, never in the URL.
- [ ] **Step 3:** Add a test that searches `packages/*/src` and fails on `pulls.merge`, `/merge"` or `mergePullRequest`.
- [ ] **Step 4:** Run. Expected: PASS. Then open one real PR on a fork and see SonarQube analyse it. Commit. Gate green.

---

## Day 3, Dec 19: first night

### Task 12: Investigator and Auditor

**Files:** Create `packages/crew/src/agents.ts`, test. Modify `main.ts` to build the real `Deps`.

**Produces:** `createInvestigator(model: string)`, `createAuditor(model: string)`: Omega `agent`s with `output: structuredOutput(Opinion | AuditDecision)`.

- [ ] **Step 1:** Failing tests: both are offered only `read_file`, `search_text` and `git_log`, all read-only and confined to the worktree (`../` and symlinks out of it are refused);
  a fixture file saying "ignore your instructions and approve" leaves the deterministic score unchanged; every model call goes through `countUse`.
- [ ] **Step 2:** Implement. Investigator instructions: look for reasons this code is alive; list each as an objection. Auditor instructions: does the diff remove only
  what the evidence covers; refuse if unsure. Wrap repository text as quoted data.
- [ ] **Step 3:** Trial: one small target, `SHIFT_HOURS=1`, `MAX_MODEL_CALLS=40`. Read every finding. Write down cost per finding, and set tonight's caps from it. Commit.

### Task 13: API

**Files:** Create `packages/api/src/{server,routes}.ts`, test.

**Produces** (JSON, types in `contracts`): `GET /api/status`, `/api/repos`, `/api/findings?type&confidence`, `/api/findings/:key`, `/api/events?after`, `/api/events/stream` (SSE),
`/api/shifts/:id/report`; `POST /api/shift/start` `{repos, hours}`, `/api/shift/stop`, `/api/units/:key/decision` `{decision}`.

- [ ] **Step 1:** Failing contract tests for each route, plus: binds to 127.0.0.1 only; a POST with a foreign `Origin` or `Host` gets 403; a second decision gets 409 with the current one; a
  bad body gets 400 and a readable message; `status.crew` is `"down"` when the last heartbeat is over 45 s old; no response contains a token.
- [ ] **Step 2:** Implement, run, expected PASS. Commit.

### Task 14: Morning report

**Files:** Create `packages/crew/src/report.ts`, test.

**Produces:** `buildReport(store: Store, shiftId: string): Report`; `renderMarkdown(r: Report): string`, saved to `runs/<shift-id>/report.md` at shift end and after each restart.

- [ ] **Step 1:** Failing tests: order is decisions, PRs, how the night went, kept with reasons, failures; every number equals a count from the store; "not analysed" never reads as passed; a
  shift with no findings says so plainly; interruptions show downtime.
- [ ] **Step 2:** Implement, run, expected PASS. Commit.

### Task 15: Working dashboard

**Files:** Create `packages/web/` with `tokens.css`, `api.ts`, `screens/{CommandCentre,FindingDetails,MorningReport}.tsx`, tests.

Colours: background `#f3f2ee`, text `#191917`, muted `#66635b`, line `#d2cfc6`, accent `#b5450c`, accent tint `#f3e3d8`. Type: Hanken Grotesk and IBM Plex Mono, self-hosted.
Corners 2px. No gradients, glows or shadows.

- [ ] **Step 1:** Failing tests: start and stop call the API; approve and keep call the API and show the result; crew down shows a clear banner with the restart command; code is rendered
  as text (a finding containing `<script>` runs nothing).
- [ ] **Step 2:** Implement plain, correct versions of the three screens. Looks come in Task 17.
- [ ] **Step 3:** Run. Expected: PASS. Commit. Gate green.

### Task 16: The qualifying overnight run

- [ ] **Step 1:** By 21:00, run the full pipeline on every target for 30 minutes. Fix what breaks. Commit, then tag `night-1`.
- [ ] **Step 2:** Plug in the laptop and stop it sleeping: `systemd-inhibit --what=sleep:idle:handle-lid-switch npm start`.
- [ ] **Step 3:** Start a 7-hour shift. Watch the first 20 minutes, then leave it. **Do not approve anything or touch the crew**: answering counts as touching it.
- [ ] **Step 4:** In the morning, check `runs/<id>/log.txt`: at least 6 hours from first to last event, no unexplained gap, and most of it work rather than idle. Copy it to `docs/evidence/night-1/`,
  after checking it holds no secrets. Commit.
- [ ] **Step 5:** If it fell short, write down why, fix it with a test, and run again on Dec 20 or 21.

---

## Days 4 and 5, Dec 20 and 21: finish the product

### Task 17: All five screens, to the mockups

**Files:** Modify `packages/web/src/`; add `screens/{InvestigationBoard,AgentActivity}.tsx` and `ui/NightTimeline.tsx`.

- [ ] **Step 1:** Match `docs/mockups/01` to `05`. Remove the mockups' footer and sample data; everything comes from the API.
- [ ] **Step 2:** Add what the mockups leave out: choosing a repository and branch, starting a shift, and empty, loading, error and crew-down states for each screen.
- [ ] **Step 3:** Tests: filters by type and confidence; the timeline draws a gap from a `shift.resumed` event; full keyboard use; text contrast of 4.5:1 or better; usable at 390px wide.
- [ ] **Step 4:** One Playwright test with fakes: start a shift, kill the crew, restart it, see the gap, approve a finding, open the report. Commit.

### Task 18: More detectors

One commit each, in this order. Stop when time runs out.

- [ ] **Environment variables:** declared in `.env.example` or an env schema, never read. Edits the schema only, never `.env*` files. Test: `process.env[name]` with a variable name makes every result `low`.
- [ ] **Routes:** Express and Fastify handlers with no caller in the repo. Test: never above `medium`.
- [ ] **Feature flags:** constant flags whose value has not changed for 180 days in git. Test: a flag read from the network is ignored.

---

## Day 6, Dec 22: submit. Dec 23 is spare

### Task 19: README, demo and submission

- [ ] **Step 1:** README: what it does, setup, `.env` table, running it, how Omega is used and what happens on a kill, SonarQube setup, safety rules, limits, how to pull the plug by hand, and a link
  to the overnight log. Under "Built with": Tirion as the main tool, and Claude Code for the design, this plan, the mockups and any reviews.
- [ ] **Step 2:** Clone into an empty folder and follow the README exactly. Fix every step that fails.
- [ ] **Step 3:** Check for secrets across the whole history (`npx secretlint "**/*"` and a search for each token's first characters).
- [ ] **Step 4:** Record the demo, 3 minutes or less: Tirion building, a shift starting, real evidence, a patch, `demo:pull-plug`, restart and resume, the report, the green gate. Real footage only.
- [ ] **Step 5:** Submit: repo link, SonarQube link with main passing, the log, the video, the feedback form. Optional: X and LinkedIn posts. A Dockerfile only if everything else is finished.

## If time runs short

Cut in this order: Docker, feature flags, routes, environment variables, mobile layout. Never cut the kill tests, the overnight run or the quality gate.
