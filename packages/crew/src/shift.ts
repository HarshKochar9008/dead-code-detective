import { type ActivityEvent, type Command, type Shift, count, duration } from "@dcd/contracts";
import { type Store, createEventLog } from "@dcd/store";
import { type RepoConfig, heldOf } from "@dcd/integrations";
import { type JsonObject, type OmegaWorkflow, createOmega } from "@future-agi/omega-core";
import { z } from "zod";
import { type CrewConfig, MAX_SHIFT_HOURS, readConfig } from "./config.ts";
import { type Deps, type StepWatcher, extendDeps } from "./deps.ts";
import { type Jobs, openJobs } from "./jobs.ts";
import { Journal } from "./journal.ts";
import { Limits } from "./limits.ts";
import { acquireLock } from "./lock.ts";
import { type Leftovers, Queue } from "./queue.ts";
import { ReportFile } from "./report-file.ts";
import { CREW_GAP, CREW_STARTED, CREW_STOPPED, IDLE, SHIFT_RESUMED, StepLog } from "./step-log.ts";
import { Watch } from "./watch.ts";
import type { Work } from "./work.ts";
import { cleanupWorkflow } from "./workflows/cleanup.ts";
import { investigateWorkflow } from "./workflows/investigate.ts";
import { messageOf } from "./workflows/steps.ts";
import { surveyWorkflow } from "./workflows/survey.ts";

const HEARTBEAT_MS = 15_000;
const GAP_MS = 90_000;
const POLL_MS = 1_000;
const WATCH_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;

export interface RunCrewOptions {
  /** Holds `app.sqlite`, which `deps.save` has open, and `omega.sqlite`. Only one crew at a time can use it. */
  dataDir: string;
  runsDir: string;
  deps: Deps;
  /** The clock for everything the crew does. Without it, `deps.now` counts. */
  now?: () => Date;
  /** Once aborted, the current step finishes and the crew returns. The shift goes on at the next start. */
  signal?: AbortSignal;
  config?: CrewConfig;
  /** Marks every event and every shift, so that a run with fakes cannot be taken for a real one. */
  label?: string;
  /** Told about each new event. */
  onEvent?: (event: ActivityEvent) => void;
}

const HOURS_ERROR = `hours must be a number above 0 and at most ${MAX_SHIFT_HOURS}`;

const StartPayload = z.object({
  repos: z.array(z.string().regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/)).min(1),
  /** How long this shift lasts, instead of the setting. */
  hours: z.number(HOURS_ERROR).positive(HOURS_ERROR).max(MAX_SHIFT_HOURS, HOURS_ERROR).exactOptional(),
});

const CLEANUP_ERROR = "A clean-up job without a confidence";

function workflowOf(deps: Deps, { kind, confidence }: Work): OmegaWorkflow {
  if (kind === "survey") return surveyWorkflow(deps);
  if (kind === "investigate") return investigateWorkflow(deps);
  if (!confidence) throw new Error(CLEANUP_ERROR);
  return cleanupWorkflow(deps, confidence);
}

const isOver = ({ endsAt }: Shift, now: number) => now >= Date.parse(endsAt);

class Crew {
  readonly #deps: Deps;
  readonly #store: Store;
  readonly #jobs: Jobs;
  readonly #journal: Journal;
  readonly #limits: Limits;
  readonly #queue: Queue;
  readonly #watch: Watch;
  readonly #report: ReportFile;
  readonly #config: CrewConfig;
  readonly #signal: AbortSignal;
  readonly #label: string | undefined;
  /** Aborted to pause the running job after its current step. */
  #drain: AbortController | undefined;
  /** Aborted to end the wait of a crew with nothing to do. */
  #waiting: AbortController | undefined;
  #lastBeat = 0;
  /** Only sets the pace of the checks. What they found is in the database. */
  #nextWatch = 0;
  #nextHeads = 0;

  constructor(options: RunCrewOptions, jobs: Jobs, signal: AbortSignal) {
    const { deps, runsDir, label, onEvent, config = readConfig({}) } = options;
    const now = options.now ?? (() => deps.now());
    this.#deps = extendDeps(deps, { now });
    this.#store = deps.save;
    this.#jobs = jobs;
    this.#journal = new Journal({ store: deps.save, log: createEventLog(deps.save, runsDir), now, label, onEvent });
    this.#limits = new Limits(deps.save, this.#journal, config);
    this.#queue = new Queue({ store: deps.save, jobs, limits: this.#limits, journal: this.#journal });
    this.#watch = new Watch(this.#deps, this.#journal);
    this.#report = new ReportFile({ store: deps.save, runsDir, config, now });
    this.#config = config;
    this.#signal = signal;
    this.#label = label;
  }

  async run(): Promise<void> {
    this.#boot();
    const timers = [
      setInterval(() => this.#guarded(() => this.#beat()), HEARTBEAT_MS),
      setInterval(() => this.#guarded(() => this.#poll()), POLL_MS),
    ];
    this.#signal.addEventListener("abort", this.#onAbort);
    try {
      while (!this.#signal.aborted) await this.#turn();
      this.#store.heartbeat(this.#journal.now());
      this.#write(CREW_STOPPED, "The crew was told to stop. A shift that is under way goes on at the next start");
    } finally {
      this.#signal.removeEventListener("abort", this.#onAbort);
      for (const timer of timers) clearInterval(timer);
    }
  }

  readonly #onAbort = (): void => {
    this.#drain?.abort();
    this.#waiting?.abort();
  };

  #now(): number {
    return Date.parse(this.#journal.now());
  }

  /** Writes an event that happens at most once at any moment. */
  #write(kind: string, message: string): void {
    this.#journal.write({ id: `${kind}:${this.#journal.now()}:${process.pid}`, kind, message });
  }

  #boot(): void {
    const last = this.#store.lastHeartbeat();
    const shift = this.#store.activeShift();
    this.#write(CREW_STARTED, `The crew has started, as process ${process.pid}`);
    this.#noteFakes();
    if (shift && last !== undefined) {
      const downtimeMs = this.#now() - Date.parse(last);
      const down = `${duration(downtimeMs)} (downtimeMs ${downtimeMs})`;
      this.#write(SHIFT_RESUMED, `The crew was down for ${down} and goes on with the shift`);
    }
    this.#lastBeat = this.#now();
    this.#beat();
    const newest = this.#journal.shift();
    if (newest) this.#report.write(newest.id);
  }

  #noteFakes(): void {
    if (this.#label === undefined) return;
    const id = `${this.#journal.shiftId()}:fakes`;
    this.#journal.write({ id, kind: "crew.fakes", message: "Running with fakes: nothing here is real" });
  }

  /** A timer that fails must not end the process, because the next one may work. */
  #guarded(work: () => void): void {
    try {
      work();
    } catch (error) {
      console.error(`A background check failed: ${messageOf(error)}`);
    }
  }

  /** Runs on time even during a long step, so a late beat means that the whole process stood still. */
  #beat(): void {
    const now = this.#now();
    const gap = now - this.#lastBeat;
    if (gap > GAP_MS) {
      const still = `${duration(gap)} (gapMs ${gap})`;
      this.#write(CREW_GAP, `The crew stood still for ${still}, probably because the computer slept. It goes on`);
    }
    this.#lastBeat = now;
    this.#store.heartbeat(new Date(now).toISOString());
  }

  #poll(): void {
    this.#takeCommands();
    if (!this.#waiting) return;
    const parked = this.#store.units({ state: "parked-approval" });
    if (parked.some(({ key }) => this.#store.decision(key) !== undefined)) this.#waiting.abort();
  }

  #takeCommands(): void {
    // Taking a command and doing it is one write, so a kill in between loses neither.
    const takeOne = () => {
      const command = this.#store.takeCommand();
      if (command) this.#obey(command);
      return command !== undefined;
    };
    while (this.#store.transaction(takeOne)) this.#waiting?.abort();
  }

  #obey(command: Command): void {
    const refusal = command.kind === "start" ? this.#startShift(command) : this.#stopShift();
    if (refusal === undefined) return;
    const id = `command.refused:${command.id}`;
    this.#journal.write({ id, kind: "command.refused", message: `The ${command.kind} command was refused: ${refusal}` });
  }

  #startShift({ id, payload }: Command): string | undefined {
    const { data, error } = StartPayload.safeParse(payload);
    if (error) return z.prettifyError(error);
    const active = this.#store.activeShift();
    const now = this.#now();
    if (active && !isOver(active, now)) return "a shift is already running";
    const refusal = this.#refusedRepos(data.repos);
    if (refusal !== undefined) return refusal;
    if (active) this.#store.endShift(active.id, new Date(now).toISOString());

    const startedAt = new Date(now).toISOString();
    const { hours = this.#config.shiftHours } = data;
    const endsAt = new Date(now + hours * HOUR_MS).toISOString();
    const shiftId = this.#journal.labelled(`${startedAt.replaceAll(/[:.]/g, "-")}-${id}`);
    const repos = [...new Set(data.repos)];
    this.#store.createShift({ id: shiftId, repos, startedAt, endsAt });
    const message = `The shift has started for ${repos.join(", ")} and lasts ${duration(Date.parse(endsAt) - now)}`;
    this.#journal.write({ id: `${shiftId}:started`, kind: "shift.started", message });
    this.#noteFakes();
    this.#nextHeads = 0;
    this.#nextWatch = 0;
    return undefined;
  }

  /** Why the crew cannot work on the chosen repositories: unlisted ones would only fail all through the shift. */
  #refusedRepos(chosen: readonly string[]): string | undefined {
    let listed: readonly RepoConfig[];
    try {
      const reloaded = this.#deps.reloadRepos?.();
      if (reloaded === undefined) return undefined;
      listed = reloaded;
    } catch (error) {
      return messageOf(error);
    }
    const unknown = chosen.filter((repo) => !listed.some((each) => each.repo === repo));
    if (unknown.length > 0) return `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not listed in repos.json`;
    const held = heldOf(listed, chosen);
    return held.length > 0 ? held.join(". ") : undefined;
  }

  #stopShift(): string | undefined {
    const active = this.#store.activeShift();
    if (!active) return "no shift is running";
    this.#store.endShift(active.id, this.#journal.now());
    this.#journal.write({
      id: `${active.id}:stopping`,
      kind: "shift.stopping",
      message: "A person stopped the shift. The current step finishes, and nothing new starts",
    });
    this.#drain?.abort();
    return undefined;
  }

  async #turn(): Promise<void> {
    this.#takeCommands();
    const left = await this.#queue.leftovers();
    this.#endShifts(left);
    const work = left.decided[0] ?? left.due[0] ?? left.resumable[0] ?? (await this.#freshWork(left));
    if (work) await this.#do(work);
    else if (this.#now() >= this.#nextWatch) await this.#lookAround();
    else await this.#wait(left);
  }

  /** Ends a shift whose time is over, after a job that was interrupted in it. Each end is reported once. */
  #endShifts({ resumable }: Leftovers): void {
    const active = this.#store.activeShift();
    if (active && isOver(active, this.#now()) && resumable.length === 0) {
      this.#store.endShift(active.id, this.#journal.now());
    }
    for (const { id, startedAt, endsAt, endedAt } of this.#store.shifts()) {
      if (endedAt === null || this.#store.event(`${id}:ended`)) continue;
      // Before the event, so that a kill in between leaves neither out.
      this.#report.write(id);
      const took = duration(Date.parse(endedAt) - Date.parse(startedAt));
      const why = Date.parse(endedAt) < Date.parse(endsAt) ? "because a person stopped it" : "because its time was over";
      const message = `The shift has ended after ${took}, ${why}`;
      this.#journal.write({ id: `${id}:ended`, kind: "shift.ended", message, shiftId: id });
    }
    this.#report.refresh();
  }

  async #freshWork({ threads }: Leftovers): Promise<Work | undefined> {
    const shift = this.#store.activeShift();
    if (!shift || isOver(shift, this.#now())) return undefined;
    const unchecked = shift.repos.filter((repo) => (this.#store.head(repo)?.checkedAt ?? "") < shift.startedAt);
    if (unchecked.length > 0 && this.#now() >= this.#nextHeads) {
      this.#nextHeads = this.#now() + WATCH_MS;
      await this.#watch.heads(unchecked);
      // The checks take time, in which a person may have stopped the shift.
      if (this.#store.activeShift()?.id !== shift.id) return undefined;
    }
    return this.#queue.fresh(shift, threads);
  }

  async #lookAround(): Promise<void> {
    const repos = this.#store.activeShift()?.repos ?? [];
    const prs = this.#store.prs({ state: "open" }).length;
    await this.#watch.heads(repos);
    await this.#watch.prs();
    await this.#watch.tidy();
    this.#nextWatch = this.#now() + WATCH_MS;
    if (repos.length === 0) return;
    const looked = `${repos.join(", ")} and ${count(prs, "open pull request")}`;
    this.#write(IDLE, `Nothing to do. Checked ${looked}; next check in ${WATCH_MS / 60_000} min`);
  }

  /** Waits for the next check, blocked job or end of the shift. A command, a decision or an abort ends it early. */
  async #wait({ nextDue }: Leftovers): Promise<void> {
    const shift = this.#store.activeShift();
    const until = Math.min(this.#nextWatch, nextDue, shift ? Date.parse(shift.endsAt) : Infinity);
    this.#waiting = new AbortController();
    if (this.#signal.aborted) return;
    await this.#deps.delay(Math.max(1, until - this.#now()), this.#waiting.signal);
    this.#waiting = undefined;
  }

  async #do(work: Work): Promise<void> {
    if (this.#signal.aborted) return;
    const drain = new AbortController();
    this.#drain = drain;
    const wake = work.state.startsWith("parked-");
    try {
      const deps = this.#depsFor(work, drain);
      const state = await this.#jobs.run({
        threadId: work.threadId,
        workflow: workflowOf(deps, work),
        input: work.input,
        app: createOmega(),
        drain: drain.signal,
        wake,
      });
      if (state === "failed") this.#queue.fail(work, "Omega could not run it");
      if (state === "paused") this.#notePause(work, drain.signal.reason);
    } catch (error) {
      this.#queue.fail(work, messageOf(error));
    } finally {
      this.#drain = undefined;
    }
  }

  #depsFor(work: Work, drain: AbortController): Deps {
    return extendDeps(this.#deps, {
      watcher: this.#watcherFor(work, drain),
      delay: (ms) => this.#deps.delay(ms, drain.signal),
      onUse: (kind) => this.#limits.spend(kind),
      isStopping: () => drain.signal.aborted,
    });
  }

  #watcherFor(work: Work, drain: AbortController): StepWatcher {
    const log = new StepLog(this.#journal, this.#store, work);
    return {
      started: (step) => log.started(step),
      parked: (step, kind, reason) => log.parked(step, kind, reason),
      finished: (step, output: JsonObject, next) => {
        log.finished(step, output);
        // A stop that came during this step must keep the next one from starting.
        this.#takeCommands();
        const reason = next === undefined ? undefined : this.#limits.hold(work, next, output);
        if (reason !== undefined) drain.abort(reason);
      },
    };
  }

  /** The unit is back in the queue, and says why. One that paused after its last step is done all the same. */
  #notePause({ key = "" }: Work, why: unknown): void {
    const unit = this.#store.unit(key);
    const reason = typeof why === "string" ? why : "Paused with the crew, and goes on with it";
    if (unit && unit.state !== "done") this.#store.upsertUnit({ ...unit, state: "queued", reason, updatedAt: this.#journal.now() });
  }
}

/**
 * Runs the crew until `signal` aborts. Progress is in the two databases only, so after a kill at any moment the next
 * call goes on at the step that was running. Throws `CrewRunningError` if another crew uses the data folder.
 */
export async function runCrew(options: RunCrewOptions): Promise<void> {
  const { dataDir, deps, signal = new AbortController().signal } = options;
  const release = acquireLock(dataDir, deps.save);
  try {
    const jobs = await openJobs(dataDir);
    try {
      await new Crew(options, jobs, signal).run();
    } finally {
      jobs.close();
    }
  } finally {
    release();
  }
}
