# Dead Code Detective, explained simply

![How Dead Code Detective works](architecture.png)

## In one sentence

You go to sleep. A crew of six helpers works through your JavaScript or TypeScript projects all night, finds code that
nothing uses any more, proves it, removes it carefully, and leaves you **draft pull requests** and **one report** to read
in the morning. It never changes your main branch and never merges anything by itself.

## Why this is useful

Old projects collect code that nobody calls any more: functions left behind after a refactor, files nobody imports,
packages still listed in `package.json` but never used. This "dead code":

- makes the project harder to read and slower to install and build;
- confuses new team members ("is this still used?");
- hides real problems and keeps outdated dependencies around.

Removing it by hand is slow and risky, because it is hard to be sure that something is truly unused. Dead Code Detective
does the slow, careful part for you, and leaves the final decision to you.

## Use cases

| Who | Situation | What they get |
|---|---|---|
| A solo developer | A side project grew messy over a year | Small PRs that each remove one unused piece, with proof |
| A team lead | Before a big refactor, they want to know what is safe to delete | A morning report listing what is used, what is dead, and why |
| A maintainer of an open-source library | Old exports pile up | Evidence for each export: who imports it, if anyone |
| Someone inheriting a codebase | They do not know which parts matter | A map of what is really in use, built overnight |
| A hackathon or student project | Copied code and unused packages everywhere | Unused dependencies removed, with the tests run before and after |

## How it works, step by step

Think of it as a careful detective agency with six specialists. Each step is saved as it finishes, so nothing is lost
if the computer crashes.

### 1. You set it up (once)

- You list your repositories in `repos.json`.
- You put two keys in `.env`: a **GitHub token** (to open draft PRs) and an **AI model key** (Gemini is free; Claude
  works too).
- In the dashboard you tick the repositories you want, choose how many hours, and press **Start a shift**.

### 2. Survey: "Is the project healthy, and what looks unused?"

- The **Test Engineer** downloads the project into a separate folder, installs it and runs its tests, lint and build
  **before changing anything**. This is the "before" score. If something already fails, the crew only reports on that
  project and changes nothing.
- The **Scout** scans the code and makes a list of **suspects**: files, exports, functions and packages that nothing seems
  to use.

### 3. Investigate: "Is each suspect really unused?"

- The **Archaeologist** searches the whole project for any trace of the suspect: imports, plain-text mentions, dynamic
  loading, test files.
- The **Investigator** (an AI) reads that evidence and **argues for keeping** the code. If it finds a real use, the code
  is kept. Example from a real run: the scanner thought `llmChat` in `lablens` was unused, and the Investigator found it
  called on line 59 of the same file, so it was kept.
- The **Auditor** (an AI) gives a second opinion on anything that still looks dead, and sets a confidence: high, medium
  or low. An AI may only *lower* confidence, never raise it.

Most suspects end here as **Kept: it is in use**. That is the crew doing its job: it would rather keep code than break
your project.

### 4. Clean up: "Remove it, and prove nothing broke"

- The **Cleaner** uses Tirion, a coding agent, to delete the dead code in a separate copy of the project, never in your
  own folder. One small change at a time.
- The **Test Engineer** runs the same checks again. The "after" score must be as good as the "before" score, or the change
  is thrown away.
- **High confidence**: the crew pushes a branch and opens a **draft** pull request on GitHub.
  **Medium or low confidence**: the change waits until you approve or reject it.
- If SonarQube is set up, it checks each draft PR, and the crew marks the PR ready only when it passes.

### 5. You review in the morning

- Read the **Morning Report** in the dashboard (or `runs/<shift>/report.md`): what needs your decision, which PRs are
  ready, what was kept and why, what failed.
- Approve or reject the changes the crew was unsure about.
- Review the draft PRs on GitHub. **Merging is always your choice.**

## What you need

| What | Notes |
|---|---|
| A computer with Node.js 22.18 or later, and git | Linux or macOS |
| Tirion | Installed and logged in to an AI provider. The Cleaner uses it |
| A GitHub account | The repositories must be public, and yours or your forks |
| A GitHub token | Fine-grained, only for those repositories: Contents write, Pull requests write, Metadata read |
| An AI model key | Gemini from aistudio.google.com is free. Or Anthropic, OpenAI, Groq, OpenRouter, xAI, DeepSeek, Mistral |
| SonarQube Cloud | Optional |

## Getting started

```sh
npm install
cp repos.example.json repos.json     # then list your repositories
cp .env.example .env                 # then fill in GITHUB_TOKEN, MODEL and the model's key
npm run crew -- --check              # checks everything; costs nothing
npm run build                        # builds the dashboard once
npm start                            # starts the crew and the dashboard
```

Open http://127.0.0.1:4310, tick your repositories, pick the hours and press **Start a shift**.

Example `.env` lines for the free Gemini model:

```
MODEL=google:gemini-3.5-flash-lite
GEMINI_API_KEY=your-key-here
MAX_MODEL_CALLS=300
MAX_TIRION_RUNS=15
```

`MODEL` must include the vendor before the colon (`google:`). Without it the crew refuses to start.

## Using the dashboard

- **Start a shift**: search for a repository, tick it, pick 1, 3 or 7 hours, press Start. The budget line tells you how
  the AI calls are shared between the repositories you picked. Your last choice is remembered.
- **Repositories on hold** are greyed out with the reason, and cannot be picked. Put a repository on hold by adding
  `"hold": "why"` to its line in `repos.json`.
- **Investigation results** lists every suspect and its verdict. **Details** shows all the evidence, the AI's opinion
  and the full history.
- **Recent activity** shows each step as it happens, with the agent and the repository.
- **Morning Report** (the page icon on the left) is the summary to read after the shift.
- **Stop after this step** ends a shift cleanly. Nothing is lost.

## Good to know

- **It is slow on purpose.** Installing and testing each project takes minutes, and each AI answer takes 10–20 seconds.
  First PRs usually appear hours into a shift, not minutes.
- **The budget limits a shift.** When `MAX_MODEL_CALLS` or `MAX_TIRION_RUNS` is used up, the remaining work waits for the
  next shift. Raise them in `.env` and restart `npm start` for more work per night.
- **Free AI tiers get busy.** Gemini sometimes answers "high demand" (error 503). The crew pauses that suspect and tries
  again later. Nothing breaks.
- **Keep the computer awake** during a shift, with the `npm start` terminal open. If it sleeps or closes, run `npm start`
  again: the shift goes on where it stopped.
- **Projects need a `package.json` at the top.** Without one, the Scout cannot scan it.

## Is it safe?

| Worry | What the crew does |
|---|---|
| "Will it break my code?" | It only opens **draft** PRs, after the tests pass as well as before. It never merges and never pushes to your main branch |
| "Will it delete something that is used?" | Every suspect needs evidence, an AI argues for keeping it, and unsure changes wait for you |
| "Are my keys safe?" | They stay in `.env` on your computer, which git ignores. They are removed from every log, event and report, and are never passed to the project's own scripts or to Tirion |
| "Can someone else reach the dashboard?" | No. It answers only on this computer (127.0.0.1) and refuses other sites |
| "Can it run up a big bill?" | No. Every shift has hard limits on AI calls and Tirion runs |
| "What if it crashes?" | Every finished step is saved. On restart it continues and never repeats finished work |

**One real risk remains:** the crew installs and tests your projects, which runs their own scripts on your computer, just
like running `npm install` yourself. Only list projects you trust. A project whose history you do not trust belongs on
hold. For extra safety, run the crew in a virtual machine or container.

## Glossary

| Word | Meaning |
|---|---|
| Dead code | Code that nothing in the project uses any more |
| Shift | One overnight run, for the repositories and hours you chose |
| Finding or suspect | Something that looks unused and is being checked |
| Kept | The crew found a real use, so nothing changes |
| May be dead | The crew found no use; a change may follow |
| Draft pull request | A proposed change on GitHub that cannot be merged by accident |
| Baseline | The test, lint and build results before any change |
| Tirion | The coding agent the Cleaner uses to make the change |
