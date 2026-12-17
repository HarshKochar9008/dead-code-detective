# Dead Code Detective: rules for agents

The plan is `docs/plan.md` and the design is `docs/design.md`. Work through one task at a time, test first.

## Running the checks

```sh
npm ci --ignore-scripts   # install exactly what package-lock.json lists
npm run typecheck         # sources and tests
npm run lint              # no warnings allowed; includes SonarQube's rules
npm test                  # all tests once
npm run coverage          # tests, 80% thresholds, coverage/lcov.info
```

Run typecheck, lint and coverage before calling a task done.

Lint applies the recommended rules of `eslint-plugin-sonarjs` to every `.ts` file, so most SonarQube issues show up before a
push. Fix what it reports in the code. Never disable a rule inline; if one is wrong for a whole class of files, turn it off for
those files in `eslint.config.js` with a one-line reason.

Node runs the `.ts` files directly by type stripping, so write relative imports with the `.ts` extension and use only
erasable syntax (no `enum`, `namespace` or parameter properties). Do not add `tsx`, `ts-node` or a bundler to run them.
The one root `tsconfig.json` covers every package's `src` and `test`; a new package does not get its own. Nothing is compiled
to disk, so there is no build script.

## Crew and API

- The crew is the only process that writes events and the files under `runs/`. The API reads the store and writes only
  commands and decisions.
- What the API answers has a Zod schema in `packages/contracts`, which the dashboard shares.
- The report and the API give counts of stored rows and events, never a number of their own.
- In `report.md`, text from a repository or a model goes through `code` or `said` in `report-markdown.ts`.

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
