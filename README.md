# Dead Code Detective

**New here?** Read [Dead Code Detective, explained simply](docs/OVERVIEW.md): what it does, use cases, a picture of how it works, and how to start.

![How Dead Code Detective works](docs/architecture.png)

**Status: working, and run on real repositories with a real model.** The crew survives being killed at any step (see the
pull-the-plug test below). It has run unattended for 7 hours (shift `2026-12-18T19-59-37-142Z-13`, log in `runs/`), surveyed
real repositories, and opened real draft pull requests that Tirion wrote and the repository's own checks passed, for example
[dcd-demo-bakery#1](https://github.com/HarshKochar9008/dcd-demo-bakery/pull/1) and
[#2](https://github.com/HarshKochar9008/dcd-demo-bakery/pull/2). Its Morning Report is a dashboard, a voice note and a Discord post.

**Demo video:** [Watch Dead Code Detective at work](https://drive.google.com/file/d/1CRpp2mOGfo-61W7nB3PbuA_NHCb65A0B/view?usp=sharing)

**Built with Tirion, runs on Omega.** [Tirion](#built-with), Sonar's coding agent, wrote the crew (its commits say "Built with
Tirion"), and the Cleaner hands every removal to Tirion (`tirion --prompt`) at night. The six agents run on
[Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core` and `@future-agi/omega-memory` 1.4.1): each finding is an
Omega workflow (`packages/crew/src/jobs.ts`, `packages/crew/src/workflows/`) whose steps are saved as they finish, so a crew
killed mid-step picks up at that step and never repeats finished work (`npm run demo:pull-plug`).

**SonarQube Cloud:** [HarshKochar9008_dead-code-detective](https://sonarcloud.io/project/overview?id=HarshKochar9008_dead-code-detective),
quality gate passing on `main`.

## What it does

Six agents look for dead code in a JavaScript or TypeScript repository, gather evidence that it is dead, remove it in
small tested patches and open draft pull requests. The crew never merges one. It survives being killed mid-job and leaves
one report to read in the morning.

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
npm run build       # the dashboard, into packages/web/dist
```

## Setting it up

You also need git, and [Tirion](#built-with) with a model provider connected.

1. Copy `repos.example.json` to `repos.json` and list the repositories. The crew clones nothing else. **It runs their
   install scripts and tests as your user**, so list only code that you trust. They must be public, because the crew clones
   without a token, and the crew pushes branches to them, so they must be yours or your forks. `sonarProject` is
   optional: without it a pull request stays a draft and counts as not analysed.
2. Copy `.env.example` to `.env` and fill in at least these:

| Setting | What it is |
|---|---|
| `GITHUB_TOKEN` | Needs `Contents: write`, `Pull requests: write` and `Metadata: read` on those repositories |
| `MODEL` | The model of the Investigator and the Auditor, as `vendor:model` |
| the vendor's key | See the next table |
| `SONAR_TOKEN` | Only if the SonarQube projects are not public. `SONAR_HOST` is SonarQube Cloud unless you change it |

| Vendor in `MODEL` | Its key |
|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` |
| `openai` | `OPENAI_API_KEY` |
| `google` | `GEMINI_API_KEY` |
| `groq` | `GROQ_API_KEY` |
| `openrouter` | `OPENROUTER_API_KEY` |
| `xai` | `XAI_API_KEY` |
| `deepseek` | `DEEPSEEK_API_KEY` |
| `mistral` | `MISTRAL_API_KEY` |

3. See whether it all works. This starts nothing and costs nothing:

```sh
npm run crew -- --check
```

It reads the settings, runs `git --version` and `tirion --version`, and looks at each repository. It does not ask the
model or SonarQube, so a wrong key for those shows only later.

## Running it

```sh
npm run crew -- --start --hours 1   # begins a shift for every repository in repos.json
npm run crew                        # goes on with a shift that was interrupted, or waits for one
```

Without `--hours` a shift lasts `SHIFT_HOURS`. Before the first one, set `MAX_MODEL_CALLS` and `MAX_TIRION_RUNS` low: they
are the limits on what a shift can cost. Every request to the model counts, also those between an agent's tool calls and
those that failed. At the limit the job that is under way waits for the next shift. Each Tirion run makes requests of its
own, at most `CLEANER_MAX_REQUESTS`.

The log is in `runs/<shift>/log.txt`. Ctrl+C lets the current step finish.

To run the crew, the API and the dashboard in one terminal, build the dashboard once and start them together:

```sh
npm run build
npm start                  # the crew, and the API with the dashboard on http://127.0.0.1:4310
npm start -- --fakes       # the same with fakes
npm run dev                # the same, with the dashboard on http://127.0.0.1:5199, and the API restarting when its code changes
```

Ctrl+C reaches both. If the crew ends, the API stays, so the dashboard can say that the crew is down and how to start it.

### The morning report

`runs/<shift>/report.md` says what needs your decision, which pull requests are there, how the night went, what was kept
and why, what failed and what waits. Every number in it counts stored rows or events. The crew writes it when the shift
ends and each time it starts, and again when a decision or a pull request changes after the shift. While the crew is down
the file stays as it was.

### Hear your morning report

The Morning Report in the dashboard has a **Listen to the report** button. It reads the report aloud, the bad news first:
what was stopped for safety, how long the crew was idle, how much of the budget it used, then what was kept and what waits
for you. With `VOICE_URL` set (below) it plays the speech service's reading; otherwise, or if that service fails, it uses
your browser's own voice, which needs nothing installed and no key. With the KittenTTS settings below, `npm start` starts
the local voice too, so there is nothing else to run. The API keeps each shift's reading in memory, so playing it again is
at once; a new reading is made only when the report's words or the voice settings change.

The words come from the same stored counts as `report.md`, through a fixed text, not a model, so the voice can say nothing
that the written report does not. To keep the note as a file, for a chat or an email, set `VOICE_URL` in `.env` to any
OpenAI-compatible speech service and run:

```sh
npm run crew -- --voice-report <shift>   # writes runs/<shift>/report-voice.wav and report-voice.txt
```

| Service | `VOICE_URL` | `VOICE_MODEL` and `VOICE_NAME` |
|---|---|---|
| OpenAI, with `VOICE_API_KEY` | `https://api.openai.com/v1` | `tts-1` and `alloy` |
| KittenTTS on this machine's CPU: `npm run voice` (needs [uv](https://docs.astral.sh/uv/)) | `http://127.0.0.1:4311/v1` | `kitten-tts-mini-0.8` and `Jasper` (or Bella, Luna, Bruno, Rosie, Hugo, Kiki, Leo) |
| A free local server, such as Kokoro | its address, such as `http://127.0.0.1:8880/v1` | what that server offers |

To post the report to a Discord channel, make a webhook for it (Server Settings, Integrations, Webhooks, New Webhook),
put its address in `DISCORD_WEBHOOK_URL` in `.env`, and run:

```sh
npm run crew -- --discord-report <shift>   # posts the summary, report.md and, if there is one, report-voice.wav
```

The message is the same words the voice says, and it pings nobody. Make the voice note first to have it play in the channel.

### Approving a change

A change of medium or low confidence waits until you decide. The report gives the command for each:

```sh
npm run crew -- --approve <unit key>
npm run crew -- --reject <unit key>
```

Both only store the decision, in another terminal while the crew runs or while it is down. The crew acts on it when it
runs. The first decision on a change stays. For a run with fakes, add `--fakes`.

### The API

```sh
npm run api              # on http://127.0.0.1:4310, or the API_PORT of .env
npm run api -- --fakes   # shows the data of a crew with fakes
```

It runs beside the crew, and goes on when the crew is killed. It only reads what the crew stored, and stores commands and
decisions for it. It listens on this computer only, and refuses other sites and other host names.

| Request | What it does |
|---|---|
| `GET /api/status` | Whether the crew is up, the shift, the running step, counts and use |
| `GET /api/repos` | The repositories in `repos.json` and their last survey |
| `GET /api/findings` | A page of findings. Takes `repo`, `type`, `confidence`, `status`, `needsDecision=true`, `limit` and `offset` |
| `GET /api/findings/<key>` | One finding with its evidence, change, checks, decision and history. Takes `repo` |
| `GET /api/units/<key>` | One change with its findings and history |
| `GET /api/events` | A page of events. Takes `after` and `limit` |
| `GET /api/events/stream` | Every event after `after`, and then each new one, as server-sent events |
| `GET /api/shifts/<id>/report` | The morning report as JSON |
| `POST /api/shift/start` | `{"repos": ["owner/name"], "hours": 7}`, for at most 12 hours |
| `POST /api/shift/stop` | `{}`. The current step finishes |
| `POST /api/units/<key>/decision` | `{"decision": "approved"}` or `"rejected"` |

A `POST` needs the content type `application/json`. An error is `{"error": "..."}`.

### The dashboard

The API serves it from `packages/web/dist`, so it needs `npm run build` first. It is plain and quiet: a white canvas with
a narrow rail on the left carrying the 007 Detective mark, near-black text in Hanken Grotesk, soft grey pills, black pill
buttons, and thin lines between figures instead of boxes. Colour is kept for small marks, a bar split by
verdict, and a honeycomb of six shares over a blurred, multicoloured glow (green where a share is high, amber in the middle,
red where it is low). Every share is worked out from stored counts, and each is also given as a number. A toggle
switches to a dark theme, which grows out of the button as a blurred circle where the browser supports view transitions;
the choice is remembered, and the first visit follows the system. The mark is drawn in the text colour, so it is black on
the light theme and white on the dark one. Every screen works down to a 390 px phone with no sideways scrolling. All fonts
and images are served by the API itself.

The 007 mark is also a gun. On the front door each click fires a bullet across the screen with a gunshot and a recoil, at
most once a second. In the dashboard the mark fires once, the page blurs away, and the front door opens at two seconds.
With reduced motion only the sound plays, or the front door opens at once. The sound is served by the API like every other
file, which is why its content security policy allows `media-src 'self'`.

The first visit in a browser tab opens on a front door that fits one screen: the name, one sentence, and the night owl, a
3D owl whose eyes follow the pointer, above a game of noughts and crosses you can play for fun. "Enter the Command Centre"
goes straight in. Then there are three screens:

- **Command Centre** (`/`): the crew's state and the step that runs, a panel that starts a shift for the repositories and
  hours you choose (or stops one after the current step), the number of changes that wait for you beside a bar of the
  findings by verdict, four figures (findings, investigated, potentially dead, PRs ready), then the pending decisions or,
  at a switch, the newest findings with their verdict and pull request, and beside them recent activity and the
  repositories.
- **Finding Details** (`/findings/<repo>/<key>`): the evidence with file and line, the Investigator's opinion, the verdict's
  reasons, the diff, the checks before and after, the audit, and the pull request with SonarQube's result. Approve or keep
  the change there. If someone decided first, it says which decision counts.
- **Morning Report** (`/report/<shift>`): a summary of the shift and its outcome, the pull requests ready for review beside a
  bar of the patches whose checks held, four figures (potentially dead, lines ready to remove in the patches that wait for
  you, pending reviews, kept), and next steps taken from the report. Then the report, most urgent first: Critical (failed or blocked changes and pull requests whose SonarQube check
  failed), Needs review, Pull requests, Safe to ignore (what was kept), and Waiting; how the night went and the full record
  sit beside them. Every figure is a count from the report; `report.md` keeps its own order.

It follows the event stream and loads what it shows again at most once a second. If the stream is lost it asks every 5
seconds, and says so at the top right; a screen that could not be loaded again says how old its data is. When the crew is
down, every screen shows the command that starts it again. A run with fakes is labelled on every screen. Text from a
repository is only ever shown as text, and a pull request is linked only if its address is on `https://github.com`.

To work on the dashboard, run the API and then `npm run web`, which serves it on Vite's port and passes `/api/` on to the
API.

### What the agents can do

The Investigator and the Auditor can read files, search for text and list commits, in a checkout of one commit that is
made for each question. They cannot read outside it, in `.git` or in `.env*` files, and cannot change or run anything. What
they read reaches them marked as data. Text in a repository may still mislead a model. So the confidence comes from fixed
rules that an answer can only lower, and a medium or low change needs a person whatever the Auditor says.

## Try pulling the plug

With fakes the crew needs no settings. It changes nothing outside `data-fakes/` and `runs-fakes/`, and every message in its
log is marked `[fake]`.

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

To look for dead code the crew installs a repository's packages once for each commit. It keeps that checkout while there
is work, and removes it once there is nothing left to do.

## SonarQube

The project's quality gate runs in CI on every push to `main` and every pull request.

The Cleaner can also use Tirion's own SonarQube check, Vortex. When Tirion reports that Vortex found issues in a change,
the Cleaner refuses the patch; a change Vortex did not look at counts as "not available", never as clean. To turn it on,
set the `TIRION_VORTEX_*` values in `.env`, or run `tirion vortex setup` once. Vortex must first be enabled for the
SonarQube Cloud organisation. It is not enabled for this project's organisation yet (`tirion vortex setup` answers "Vortex
is not enabled for the organization"), so for now the crew runs without it.

## Built with

- **Tirion** built the crew and everything behind the dashboard: the contracts, the finding keys and detectors, isolated
  commands and worktrees, the Cleaner, GitHub and SonarQube's gate, the Investigator, the Auditor, the real crew, the
  morning report and the local API. That is the first 16 commits; each says "Built with Tirion, reviewed and checked
  with Claude Code".
- **Claude Code** was used for the design, the plan, the mockups, supervising Tirion's runs and reviewing every diff. It
  also wrote:
  - most of the first dashboard (Command Centre, Finding Details and Morning Report), after Tirion started it and its
    model quota ran out;
  - all later work on the web interface: the front door with the owl and the game, the redesigns, the dark theme, the
    honeycomb, the logo and the gun;
  - one change to the API so it can serve the gun's sound (the `.mp3` type and `media-src 'self'`).

  Their commit messages say so, except `cd1925f`, a small revert of the dashboard's bar that Claude Code also wrote.
- The gunshot is a sound effect the project's author downloaded for the front door.

## Licence

[Apache-2.0](LICENSE)

The owl on the front page is the 3D owl from Microsoft's [Fluent Emoji](https://github.com/microsoft/fluentui-emoji), under the MIT licence.
