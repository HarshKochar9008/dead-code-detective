import { type FindingRow, type Shift, type SurveyRow, type UnitRow, unitKey } from "@dcd/contracts";
import type { Store } from "@dcd/store";
import { z } from "zod";
import type { Journal } from "./journal.ts";
import type { Jobs, UnfinishedJob } from "./jobs.ts";
import type { Limits } from "./limits.ts";
import { JOB_FAILED, STEP_PARKED, STEP_STARTED } from "./step-log.ts";
import { type Work, candidateOf, shortCommit, toWork } from "./work.ts";
import { newFinding } from "./workflows/survey.ts";
import { threadId } from "./workflows/steps.ts";

const BLOCKED_WAIT_MS = 30 * 60_000;
const Kind = z.enum(["survey", "investigate", "cleanup"]);

/** The jobs that were begun before, in the order in which they go on. */
export interface Leftovers {
  /** Waited for a person, who has now decided. */
  decided: Work[];
  /** Blocked for long enough to be tried again. */
  due: Work[];
  /** Interrupted or paused, and allowed to go on now. */
  resumable: Work[];
  /** Every unfinished job, also one that must wait. */
  threads: ReadonlySet<string>;
  /** When the next blocked job is due. */
  nextDue: number;
}

export interface QueueOptions {
  store: Store;
  jobs: Jobs;
  limits: Limits;
  journal: Journal;
}

const failedId = (thread: string) => `${thread}:failed`;
const supersededId = (thread: string) => `${thread}:superseded`;
const unitThread = ({ repo, commit, key }: UnitRow) => threadId("cleanup", repo, commit, key);

/** Works out from the two databases what there is to do. It remembers nothing itself. */
export class Queue {
  readonly #store: Store;
  readonly #jobs: Jobs;
  readonly #limits: Limits;
  readonly #journal: Journal;

  constructor({ store, jobs, limits, journal }: QueueOptions) {
    this.#store = store;
    this.#jobs = jobs;
    this.#limits = limits;
    this.#journal = journal;
  }

  async leftovers(): Promise<Leftovers> {
    const all = (await this.#jobs.unfinished()).flatMap((job) => this.#known(job));
    const open = all.filter((work) => !this.#hasFailed(work.threadId) && !this.#isStale(work) && this.#mayGoOn(work));

    const now = Date.parse(this.#journal.now());
    const blocked = open
      .filter(({ state }) => state === "parked-blocked")
      .map((work) => ({ work, dueAt: this.#parkedAt(work) + BLOCKED_WAIT_MS }));
    const isFree = (work: Work) => this.#limits.hold(work, work.nextStep) === undefined;
    return {
      decided: this.#inTurn(
        open.filter(({ state, key = "" }) => state === "parked-approval" && this.#store.decision(key) !== undefined),
      ),
      due: this.#inTurn(blocked.filter(({ dueAt }) => dueAt <= now).map(({ work }) => work)).filter(isFree),
      resumable: this.#inTurn(open.filter(({ state }) => state === "interrupted" || state === "paused")).filter(isFree),
      threads: new Set(all.map((work) => work.threadId)),
      nextDue: Math.min(...blocked.map(({ dueAt }) => dueAt).filter((dueAt) => dueAt > now)),
    };
  }

  /** The next job that has not begun yet, from the repository that has waited longest. */
  async fresh({ repos, startedAt }: Shift, threads: ReadonlySet<string>): Promise<Work | undefined> {
    const checked = repos.flatMap((repo) => {
      const head = this.#store.head(repo);
      return head && Date.parse(head.checkedAt) >= Date.parse(startedAt) ? [{ repo, commit: head.commit }] : [];
    });
    for (const { repo, commit } of this.#inTurn(checked)) {
      const survey = this.#store.survey(repo, commit);
      const work = survey ? this.#onSurveyed(survey, threads) : await this.#survey(repo, commit, threads);
      if (work) return work;
    }
    return undefined;
  }

  /** Records that the job could not be run. It is not tried again. */
  fail({ kind, threadId: thread, repo, key = "", subject }: Work, reason: string): void {
    const updatedAt = this.#journal.now();
    // All or nothing: the event alone would stop the job being run again and leave its unit "working" for good.
    // The event goes last, because its line reaches the log files and the terminal before the commit: nothing may
    // throw after it. A line of a process killed before the commit is taken out of the files when the crew starts.
    this.#store.transaction(() => {
      const unit = this.#store.unit(key);
      if (unit) this.#store.upsertUnit({ ...unit, state: "done", outcome: "error", reason, updatedAt });
      const finding = kind === "investigate" ? this.#store.finding(repo, key) : undefined;
      if (finding) this.#store.upsertFinding({ ...finding, reasons: [`error: ${reason}`], updatedAt });
      this.#journal.write({
        id: failedId(thread),
        kind: JOB_FAILED,
        message: `The ${kind} job for ${subject} failed and is left out: ${reason}`,
        repo,
        threadId: thread,
        ...(key && { ref: key }),
      });
    });
  }

  #known({ workflowId, input, state, nextStep }: UnfinishedJob): Work[] {
    const kind = Kind.safeParse(workflowId).data;
    return kind ? [toWork(kind, input, state, nextStep)] : [];
  }

  /** The repository whose last step is longest ago comes first; within one, the order stays. */
  #inTurn<Item extends { repo: string }>(items: Item[]): Item[] {
    const servedAt = new Map(
      items.map(({ repo }) => [repo, this.#store.lastEvent([STEP_STARTED], { repo })?.seq ?? 0] as const),
    );
    return items.toSorted((a, b) => (servedAt.get(a.repo) ?? 0) - (servedAt.get(b.repo) ?? 0));
  }

  #parkedAt(work: Work): number {
    return Date.parse(this.#store.lastEvent([STEP_PARKED], { threadId: work.threadId })?.event.ts ?? this.#journal.now());
  }

  #hasFailed(thread: string): boolean {
    return this.#store.event(failedId(thread)) !== undefined;
  }

  #hasMoved({ repo, commit }: Pick<Work, "repo" | "commit">): boolean {
    const head = this.#store.head(repo);
    return head !== undefined && head.commit !== commit;
  }

  /** A survey or an investigation of an older commit, which the survey of the new one replaces. */
  #isStale(work: Work): boolean {
    return work.kind !== "cleanup" && this.#hasMoved(work);
  }

  #supersede({ threadId: thread, key = "", repo, subject }: Pick<Work, "threadId" | "key" | "repo" | "subject">): void {
    const reason = "Main moved while it waited, so it is looked at again on the new commit";
    const unit = this.#store.unit(key);
    const updatedAt = this.#journal.now();
    if (unit) this.#store.upsertUnit({ ...unit, state: "done", outcome: "kept", reason, updatedAt });
    this.#journal.write({
      id: supersededId(thread),
      kind: "job.superseded",
      message: `${subject} is dropped. ${reason}`,
      repo,
      ref: key,
      threadId: thread,
    });
  }

  /** After a stop, what was interrupted waits for the next shift, unless a person has approved it since. */
  #mayGoOn({ state, key = "" }: Work): boolean {
    const shift = this.#journal.shift();
    if (!shift?.endedAt || state === "parked-approval") return true;
    const endedAt = Date.parse(shift.endedAt);
    if (endedAt >= Date.parse(shift.endsAt)) return true;
    const decidedAt = this.#store.decidedAt(key);
    return decidedAt !== undefined && Date.parse(decidedAt) > endedAt;
  }

  async #survey(repo: string, commit: string, threads: ReadonlySet<string>): Promise<Work | undefined> {
    const work = toWork("survey", { repo, commit }, "new", "baseline");
    const isKnown = threads.has(work.threadId) || this.#hasFailed(work.threadId);
    // One that ended without a result is not tried again on the same commit.
    return isKnown || (await this.#jobs.state(work.threadId)) !== "new" ? undefined : work;
  }

  #onSurveyed(survey: SurveyRow, threads: ReadonlySet<string>): Work | undefined {
    this.#release(survey);
    const reported = this.#reported(survey);
    this.#dropQueued(survey, threads);
    if (!survey.reportOnly) this.#makeUnits(survey, reported);
    return this.#unit(survey, threads) ?? this.#investigation(reported, threads);
  }

  /** The findings of this survey, without those that are suppressed or that a unit of an older commit deals with. */
  #reported(survey: SurveyRow): FindingRow[] {
    const { repo, commit } = survey;
    const covered = new Set(this.#pendingOlder(survey).flatMap(({ findingKeys }) => findingKeys));
    return this.#store.findings({ repo }).filter((row) => {
      return row.commit === commit && !covered.has(row.key) && !this.#store.isSuppressed(repo, row.key, row.codeHash);
    });
  }

  /** The units of older commits whose code may still be in this commit and that are not finished with. */
  #pendingOlder({ repo, commit, finishedAt }: SurveyRow): UnitRow[] {
    const prs = this.#store.prs({ repo });
    const isPending = (unit: UnitRow) => {
      if (unit.state !== "done") return true;
      // Merged since the survey means that the code is still there in this commit, but not in the next one.
      return prs.some(({ unitKey: key, state, updatedAt }) => {
        return key === unit.key && (state === "open" || (state === "merged" && Date.parse(updatedAt) >= Date.parse(finishedAt)));
      });
    };
    return this.#store.units({ repo }).filter((unit) => unit.commit !== commit && isPending(unit));
  }

  /** Gives the findings the survey held for a person's decision to this commit, once that change is finished with. */
  #release(survey: SurveyRow): void {
    const { repo, commit, held = [] } = survey;
    if (held.length === 0) return;
    const pending = new Set(this.#pendingOlder(survey).map(({ key }) => key));
    const updatedAt = this.#journal.now();
    for (const found of held) {
      const row = this.#store.finding(repo, found.candidate.key);
      if (!row || row.commit === commit || pending.has(row.unitKey ?? "")) continue;
      // Rejected, or its pull request closed: it stays as the person saw it, as the survey leaves a suppressed one out.
      if (this.#store.isSuppressed(repo, found.candidate.key, found.codeHash)) continue;
      this.#store.upsertFinding(newFinding(repo, commit, found, updatedAt));
    }
  }

  /** Drops the units of older commits that were never begun. */
  #dropQueued({ repo, commit }: SurveyRow, threads: ReadonlySet<string>): void {
    for (const unit of this.#store.units({ repo, state: "queued" })) {
      const thread = unitThread(unit);
      if (unit.commit === commit || threads.has(thread)) continue;
      this.#supersede({ threadId: thread, key: unit.key, repo, subject: `${unit.path} at ${shortCommit(unit.commit)}` });
    }
  }

  /** Groups dead findings into units, for each file in which nothing is left to investigate. */
  #makeUnits({ repo, commit }: SurveyRow, reported: FindingRow[]): void {
    const waiting = new Set(reported.filter(isOpen).map(({ path }) => path));
    const groups = new Map<string, FindingRow[]>();
    for (const row of reported) {
      if (row.confidence === null || row.unitKey !== undefined || waiting.has(row.path)) continue;
      const key = unitKey({ repo, commit }, row.path, row.confidence);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const [key, rows] of groups) this.#makeUnit(key, rows);
  }

  #makeUnit(key: string, rows: FindingRow[]): void {
    const [first] = rows;
    if (!first?.confidence) return;
    const { repo, commit, path, confidence } = first;
    const updatedAt = this.#journal.now();
    const findingKeys = rows.map((row) => row.key);
    this.#store.transaction(() => {
      this.#store.upsertUnit({ key, repo, commit, path, confidence, findingKeys, state: "queued", updatedAt });
      for (const row of rows) this.#store.upsertFinding({ ...row, unitKey: key });
    });
  }

  #unit({ repo, commit }: SurveyRow, threads: ReadonlySet<string>): Work | undefined {
    return this.#store
      .units({ repo, state: "queued" })
      .filter((unit) => unit.commit === commit && !threads.has(unitThread(unit)))
      .map(({ key, path, confidence, findingKeys }) => {
        const rows = findingKeys.flatMap((each) => this.#store.finding(repo, each) ?? []);
        const input = { key, repo, commit, path, confidence, findings: rows.map(candidateOf) };
        return toWork("cleanup", input, "new", confidence === "low" ? "await_approval" : "patch");
      })
      .find((work) => this.#limits.hold(work, work.nextStep) === undefined);
  }

  #investigation(reported: FindingRow[], threads: ReadonlySet<string>): Work | undefined {
    return reported
      .filter(isOpen)
      .map((row) => {
        const { repo, commit } = row;
        return toWork("investigate", { repo, commit, candidate: candidateOf(row) }, "new", "references");
      })
      .find((work) => !threads.has(work.threadId));
  }
}

/** Not investigated yet. One that could not be investigated has a reason. */
function isOpen({ status, reasons }: FindingRow): boolean {
  return status === "candidate" && reasons.length === 0;
}
