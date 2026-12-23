import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ActivityEvent, Decision } from "@dcd/contracts";
import { type Store, openStore } from "@dcd/store";
import { type CrewConfig, MAX_SHIFT_HOURS, readConfig } from "./config.ts";
import { decideUnit, decisionText } from "./decide.ts";
import { type Deps, extendDeps } from "./deps.ts";
import { FAKE_LABEL, FAKE_REPOS, fakeDeps, fakeWorld } from "./fake-crew.ts";
import { CrewRunningError, lockOwner } from "./lock.ts";
import { realDeps } from "./real-crew.ts";
import { type Setup, checkSetup, readSetup } from "./setup.ts";
import { runCrew } from "./shift.ts";
import { realDelay } from "./time.ts";
import { readDiscord, sendToDiscord } from "./discord.ts";
import { makeVoiceNote, readVoice } from "./voice-note.ts";
import { messageOf } from "./workflows/steps.ts";

const FORCED_EXIT = 130;
const DEFAULT_STEP_MS = "3000";

const HINTS = [
  "To see whether everything works, without starting anything, run: npm run crew -- --check",
  "To try it with fakes, which change nothing outside data-fakes/ and runs-fakes/, run: npm run crew -- --fakes",
];
const WAITING = "No shift is under way, so the crew waits. To begin one, stop it and run: npm run crew -- --start";
const ASKED_FOR = "A shift was asked for while the crew was down, and begins now";
const GOES_ON = "A shift is under way already and goes on, so --start begins no other";

interface Args {
  mode: "real" | "fakes" | "check";
  /** Only store this, and run no crew. */
  decide: { key: string; decision: Decision } | undefined;
  /** Only read this shift's report aloud into a file, and run no crew. */
  voiceReport: string | undefined;
  /** Only post this shift's report to Discord, and run no crew. */
  discordReport: string | undefined;
  stepMs: number;
  start: boolean;
  hours: number | undefined;
}

function readHours(text: string | undefined, start: boolean): number | undefined {
  if (text === undefined) return undefined;
  if (!start) throw new Error("--hours needs --start");
  const hours = Number(text);
  if (hours > 0 && hours <= MAX_SHIFT_HOURS) return hours;
  throw new Error(`--hours must be a number above 0 and at most ${MAX_SHIFT_HOURS}`);
}

function modeOf({ fakes, check, start }: { fakes: boolean; check: boolean; start: boolean }): Args["mode"] {
  if ([fakes, check, start].filter(Boolean).length > 1) {
    throw new Error("Use only one of --fakes, --check and --start. With --fakes a shift begins by itself");
  }
  if (fakes) return "fakes";
  return check ? "check" : "real";
}

interface DecisionOptions {
  approve?: string | undefined;
  reject?: string | undefined;
  check: boolean;
  start: boolean;
}

function readDecision({ approve, reject, check, start }: DecisionOptions): Args["decide"] {
  const key = approve ?? reject;
  if (key === undefined) return undefined;
  if ((approve !== undefined && reject !== undefined) || check || start) {
    throw new Error("Use only one of --approve, --reject, --check and --start");
  }
  return { key, decision: approve === undefined ? "rejected" : "approved" };
}

function readArgs(args: string[]): Args {
  const { values } = parseArgs({
    args,
    options: {
      fakes: { type: "boolean", default: false },
      "step-ms": { type: "string", default: DEFAULT_STEP_MS },
      check: { type: "boolean", default: false },
      start: { type: "boolean", default: false },
      hours: { type: "string" },
      approve: { type: "string" },
      reject: { type: "string" },
      "voice-report": { type: "string" },
      "discord-report": { type: "string" },
    },
  });
  const voiceReport = values["voice-report"];
  const discordReport = values["discord-report"];
  const given = [values.check, values.start, values.approve !== undefined, values.reject !== undefined, voiceReport !== undefined, discordReport !== undefined];
  if ((voiceReport !== undefined || discordReport !== undefined) && given.filter(Boolean).length > 1) {
    throw new Error("Use --voice-report or --discord-report on its own, or with --fakes");
  }
  const stepMs = Number(values["step-ms"]);
  if (!Number.isFinite(stepMs) || stepMs < 0) throw new Error("--step-ms must be a number of milliseconds");
  return {
    mode: modeOf(values),
    decide: readDecision(values),
    voiceReport,
    discordReport,
    stepMs,
    start: values.start,
    hours: readHours(values.hours, values.start),
  };
}

/** Aborts on SIGINT or SIGTERM. A second SIGINT ends the process without waiting for the current step. */
function stopSignal(): AbortSignal {
  const stop = new AbortController();
  const onSignal = (name: NodeJS.Signals) => {
    if (stop.signal.aborted && name === "SIGINT") process.exit(FORCED_EXIT);
    stop.abort();
    console.log("Stopping after the current step. Press Ctrl+C again to exit at once.");
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  return stop.signal;
}

const print = ({ ts, agent, repo, message }: ActivityEvent) => {
  console.log([ts, agent, repo, message].filter((part) => part !== undefined).join("  "));
};

interface Place {
  dataDir: string;
  runsDir: string;
  config: CrewConfig;
  label?: string;
}

/** Runs a crew in its folders. `prepare` may leave it a command, and gives what it works with. */
async function runIn(place: Place, prepare: (store: Store) => Deps): Promise<void> {
  // Looked at before anything is written, so that a refused crew leaves no command for the one that runs.
  if (lockOwner(place.dataDir)) throw new CrewRunningError();
  const store = openStore(place.dataDir);
  try {
    await runCrew({ ...place, deps: prepare(store), signal: stopSignal(), onEvent: print });
  } finally {
    store.close();
  }
}

const isStartWaiting = (store: Store): boolean => store.commands().some(({ kind }) => kind === "start");

async function runFakes(root: string, config: CrewConfig, stepMs: number): Promise<void> {
  const dataDir = join(root, "data-fakes");
  await runIn({ dataDir, runsDir: join(root, "runs-fakes"), config, label: FAKE_LABEL }, (store) => {
    console.log("Running with fakes: nothing here is real");
    if (!store.activeShift() && !isStartWaiting(store)) store.enqueueCommand("start", { repos: [...FAKE_REPOS] });
    const fakes = fakeDeps({ dir: join(dataDir, "fakes"), store, world: fakeWorld() });
    return extendDeps(fakes, {
      now: () => new Date(),
      delay: realDelay,
      onStep: async (workflow, step) => {
        await fakes.onStep(workflow, step);
        await realDelay(stepMs);
      },
    });
  });
}

/** Leaves the crew a command to begin a shift if it was asked to, and says what it will do otherwise. */
function beginShift(store: Store, { repos }: Setup, { start, hours }: Args): void {
  const active = store.activeShift();
  if (active && Date.parse(active.endsAt) > Date.now()) {
    if (start) console.log(GOES_ON);
  } else if (isStartWaiting(store)) {
    console.log(ASKED_FOR);
  } else if (start) {
    const open = repos.filter(({ hold }) => hold === undefined).map(({ repo }) => repo);
    if (open.length === 0) throw new Error("Every repository in repos.json is on hold, so no shift can begin");
    store.enqueueCommand("start", { repos: open, ...(hours !== undefined && { hours }) });
  } else {
    console.log(WAITING);
  }
}

async function runReal(root: string, env: NodeJS.ProcessEnv, args: Args): Promise<void> {
  const { setup, problems } = readSetup(root, env);
  if (!setup) {
    const list = problems.map((problem) => `- ${problem}`);
    throw new Error(["The crew cannot start yet. Its settings are in .env and repos.json:", ...list, ...HINTS].join("\n"));
  }
  const dataDir = join(root, "data");
  await runIn({ dataDir, runsDir: join(root, "runs"), config: setup.config }, (store) => {
    beginShift(store, setup, args);
    return realDeps({ setup, store, dataDir, reposFile: join(root, "repos.json") });
  });
}

/** Gives the exit code: 1 if anything is missing. */
async function runCheck(root: string, env: NodeJS.ProcessEnv): Promise<number> {
  const lines = await checkSetup(readSetup(root, env));
  for (const { ok, text } of lines) console.log(`${ok ? "ok     " : "PROBLEM"}  ${text}`);
  console.log("Nothing was started. Neither the model nor SonarQube was asked, so their keys are not tested.");
  return lines.every(({ ok }) => ok) ? 0 : 1;
}

/** Stores a decision, also while a crew runs. Gives the exit code: 1 if this decision does not count. */
function runDecision(dataDir: string, { key, decision }: NonNullable<Args["decide"]>): number {
  if (!existsSync(join(dataDir, "app.sqlite"))) throw new Error(`There is no data in ${dataDir}, so nothing waits for a decision`);
  const store = openStore(dataDir);
  try {
    const result = decideUnit(store, key, decision, new Date());
    const isApplied = result.status === "applied";
    console[isApplied ? "log" : "error"](decisionText(key, result));
    return isApplied ? 0 : 1;
  } finally {
    store.close();
  }
}

/** Opens the stored data for work on one shift's report, beside a running crew. */
async function withReport(root: string, fakes: boolean, work: (store: Store, runsDir: string) => Promise<string>): Promise<number> {
  const dataDir = join(root, fakes ? "data-fakes" : "data");
  if (!existsSync(join(dataDir, "app.sqlite"))) throw new Error(`There is no data in ${dataDir}, so there is no report`);
  const store = openStore(dataDir);
  try {
    console.log(await work(store, join(root, fakes ? "runs-fakes" : "runs")));
    return 0;
  } finally {
    store.close();
  }
}

/** Saves a shift's morning report as a voice note. Writes only the note's two files. */
function runVoiceReport(root: string, env: NodeJS.ProcessEnv, shiftId: string, fakes: boolean): Promise<number> {
  const voice = readVoice(env);
  return withReport(root, fakes, async (store, runsDir) => {
    const file = await makeVoiceNote({ store, runsDir, shiftId, config: readConfig(env), voice });
    return `The morning report is read aloud in ${file}, and its words are beside it.`;
  });
}

/** Posts a shift's morning report to Discord. Writes nothing. */
function runDiscordReport(root: string, env: NodeJS.ProcessEnv, shiftId: string, fakes: boolean): Promise<number> {
  const webhook = readDiscord(env);
  return withReport(root, fakes, async (store, runsDir) => {
    const files = await sendToDiscord({ store, runsDir, shiftId, config: readConfig(env), webhook });
    return `The morning report is posted to Discord, with ${files.join(" and ")}.`;
  });
}

/** Runs the crew until it is told to stop, and gives the exit code. Its folders are made inside `root`. */
export async function main(args: string[], env: NodeJS.ProcessEnv = process.env, root = process.cwd()): Promise<number> {
  try {
    const given = readArgs(args);
    if (given.voiceReport !== undefined) return await runVoiceReport(root, env, given.voiceReport, given.mode === "fakes");
    if (given.discordReport !== undefined) return await runDiscordReport(root, env, given.discordReport, given.mode === "fakes");
    if (given.decide) return runDecision(join(root, given.mode === "fakes" ? "data-fakes" : "data"), given.decide);
    if (given.mode === "check") return await runCheck(root, env);
    if (given.mode === "fakes") await runFakes(root, readConfig(env), given.stepMs);
    else await runReal(root, env, given);
    return 0;
  } catch (error) {
    console.error(messageOf(error));
    return 1;
  }
}
