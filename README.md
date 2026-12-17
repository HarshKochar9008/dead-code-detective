# Dead Code Detective

**Status: under construction.** The crew runs its whole night with fakes, and survives being killed at any step. Its real
analysis, Tirion, GitHub and SonarQube parts, the API and the dashboard are not built yet.

## What it will do

An overnight crew of six agents will look for dead code in a JavaScript or TypeScript repository, gather evidence that it
is dead, remove it in small tested patches and open draft pull requests. It will never merge one. It is meant to survive
being killed mid-job, and to leave one report to read in the morning.

The design is in [docs/design.md](docs/design.md) and the build plan is in [docs/plan.md](docs/plan.md). The screens in
`docs/mockups` are mockups and contain sample data, not results.

## Commands

You need Node.js 22.18 or later.

```sh
npm install
npm run typecheck
npm run lint
npm test
npm run coverage
```

## Try pulling the plug

Until the real parts exist, the crew starts only with fakes. It then changes nothing outside `data-fakes/` and
`runs-fakes/`, and every message in its log is marked `[fake]`.

```sh
npm run crew -- --fakes             # in one terminal
npm run demo:pull-plug -- --fakes   # in another: sends SIGKILL in the middle of a step
npm run crew -- --fakes             # goes on at that step, and logs how long it was down
```

Between two steps the script waits for the next one to start, and gives up after 10 seconds.

By hand, `kill -9` with the process number in `data-fakes/crew.lock` does the same. Ctrl+C instead lets the current step
finish first; a second Ctrl+C does not wait. The log is in `runs-fakes/<shift>/log.txt`.

## Where repositories are checked out

The crew's databases and its lock are in `data/`. Clones, worktrees and the home folders of everything that runs in them
are in a work folder outside this project: `WORK_DIR` from `.env`, or `dead-code-detective` in `$XDG_CACHE_HOME` or
`~/.cache`. Inside this project, a repository could pass its checks with our packages instead of its own. For the same
reason the crew refuses to start when the work folder, or any folder above it, has a `node_modules`, a `package.json` or
a `.git`.

## SonarQube

The project's quality gate runs in CI on every push to `main` and every pull request, and Tirion's own Vortex check is not used because the SonarQube
organisation does not have Vortex enabled.

## Built with

- **Tirion** is the main build tool.
- **Claude Code** was used for the design, the plan, the mockups, supervising runs and reviewing diffs.

## Licence

[Apache-2.0](LICENSE)
