import { type ActivityEvent, type Agent, AuditDecision, GateStatus, Patch, PrRow, ValidationReport, Verdict } from "@dcd/contracts";
import type { Store } from "@dcd/store";
import type { JsonObject } from "@future-agi/omega-core";
import { z } from "zod";
import type { StepWatcher } from "./deps.ts";
import type { Journal } from "./journal.ts";
import { duration } from "./time.ts";
import type { Work } from "./work.ts";
import { Ending, type JobKind } from "./workflows/steps.ts";

/** The kinds of event that say where the crew is. Only after the first one is a step under way. */
export const STEP_STARTED = "step.started";
export const STEP_FINISHED = "step.finished";
export const STEP_PARKED = "step.parked";
/** Its id ends with the number of the crew's process. */
export const CREW_STARTED = "crew.started";
export const CREW_STOPPED = "crew.stopped";
export const PLACE_KINDS = [STEP_STARTED, STEP_FINISHED, STEP_PARKED, CREW_STARTED, CREW_STOPPED];

/** The other kinds that the report is made from. */
export const CREW_GAP = "crew.gap";
export const SHIFT_RESUMED = "shift.resumed";
export const IDLE = "idle";
export const JOB_FAILED = "job.failed";
export const JOB_FINISHED = "job.finished";
export const CHECK_FAILED = "check.failed";

/** Who does each step, and what it is for. */
const STEPS: Record<JobKind, Record<string, readonly [Agent, string]>> = {
  survey: {
    baseline: ["test-engineer", "run the repository's checks on the unchanged code"],
    scan: ["scout", "look for code that may be dead"],
    record: ["system", "save what was found"],
  },
  investigate: {
    references: ["archaeologist", "search for anything that uses it"],
    opinion: ["investigator", "ask the model for reasons to keep it"],
    check_opinion: ["investigator", "read the model's answer"],
    score: ["investigator", "work out the confidence"],
    record: ["system", "save the verdict"],
  },
  cleanup: {
    patch: ["cleaner", "remove the code"],
    validate: ["test-engineer", "run the checks with the change"],
    audit: ["auditor", "ask the model to review the change"],
    check_audit: ["auditor", "read the review"],
    await_approval: ["system", "see whether a person has decided"],
    freshness: ["archaeologist", "see whether main has moved since"],
    repatch: ["cleaner", "make the change again if main has moved"],
    revalidate: ["test-engineer", "run the checks again if main has moved"],
    open_pr: ["system", "open a draft pull request"],
    confirm_gate: ["system", "wait for SonarQube"],
    record: ["system", "save the result"],
  },
};

const GATE_TEXT: Record<GateStatus, (what: string) => string> = {
  passed: (what) => `SonarQube passed ${what}, which is now ready for review`,
  failed: (what) => `SonarQube failed ${what}, which stays a draft`,
  "not-analysed": (what) => `SonarQube did not analyse ${what}, which stays a draft`,
  pending: (what) => `SonarQube gave no result in time for ${what}, which stays a draft`,
};

export const gateText = (gate: GateStatus, what: string): string => GATE_TEXT[gate](what);

/** "1 line", "2 lines". */
export function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

const because = (reasons: string[]) => (reasons.length > 0 ? `: ${reasons.join("; ")}` : "");

function verdictText({ status, confidence, reasons }: Verdict, { subject }: Work): string {
  const result = status === "dead" ? `dead, with ${confidence} confidence` : "kept";
  return `${subject} is ${result}${because(reasons)}`;
}

function patchText({ files, added, removed }: Patch, { symbols }: Work): string {
  const size = `${count(removed, "line")} removed, ${added} added`;
  return `Removed ${symbols.join(", ")} from ${files.join(", ")}: ${size}`;
}

function validationText({ ok, after }: ValidationReport, { subject }: Work): string {
  const checks = after.map(({ name, status, tests }) => {
    const amount = tests === undefined ? "" : ` (${count(tests, "test")})`;
    return `${name} ${status}${amount}`;
  });
  return `With the change to ${subject} the checks are ${ok ? "as good as" : "worse than"} before${because(checks)}`;
}

function prText({ number, url, state }: Pick<PrRow, "number" | "url" | "state">, { subject }: Work): string {
  if (state === "open") return `Opened draft pull request #${number} for ${subject}: ${url}`;
  return `Pull request #${number} for ${subject} is already ${state}: ${url}`;
}

/** What steps give that people want to read about, under the name that the workflows use. */
const Results = z
  .object({
    verdict: Verdict,
    patch: Patch,
    validation: ValidationReport,
    audit: AuditDecision,
    pr: PrRow.pick({ number: true, url: true, state: true }),
    gate: GateStatus,
  })
  .partial();

function resultTexts(data: unknown, work: Work): [kind: string, text: string][] {
  const { verdict, patch, validation, audit, pr, gate } = Results.parse(data ?? {});
  const texts: [string, string | undefined][] = [
    ["verdict", verdict && verdictText(verdict, work)],
    ["patch", patch && patchText(patch, work)],
    ["validation", validation && validationText(validation, work)],
    ["audit", audit && `The auditor ${audit.approved ? "approved" : "refused"} ${work.subject}${because(audit.reasons)}`],
    ["pr", pr && prText(pr, work)],
    ["gate", gate && gateText(gate, `the pull request for ${work.subject}`)],
  ];
  return texts.flatMap(([kind, text]) => (text === undefined ? [] : [[kind, text]]));
}

const startedId = (threadId: string, step: string, attempt: number) => `${threadId}:${step}:${attempt}:started`;

/** The name of the step that a step's event is about. */
export function stepOf({ id, threadId }: ActivityEvent): string | undefined {
  return threadId !== undefined && id.startsWith(`${threadId}:`) ? id.slice(threadId.length + 1).split(":")[0] : undefined;
}

/** Whether the step has ever begun, even if the process was killed in it. */
export function hasStarted(store: Store, threadId: string, step: string): boolean {
  return store.event(startedId(threadId, step, 1)) !== undefined;
}

/**
 * Writes the events of one job's steps. An event's id holds the thread, the step and the attempt, so writing it again
 * changes nothing, and a step that really ran twice shows both attempts.
 */
export class StepLog implements StepWatcher {
  readonly #journal: Journal;
  readonly #store: Store;
  readonly #work: Work;
  #attempt = 1;
  #startedAt = 0;

  constructor(journal: Journal, store: Store, work: Work) {
    this.#journal = journal;
    this.#store = store;
    this.#work = work;
  }

  started(step: string): void {
    const { threadId, subject, kind } = this.#work;
    this.#attempt = 1;
    while (this.#store.event(startedId(threadId, step, this.#attempt))) this.#attempt++;
    this.#startedAt = Date.parse(this.#journal.now());
    const again = this.#attempt > 1 ? ` (attempt ${this.#attempt})` : "";
    this.#write(step, "started", STEP_STARTED, `Started ${step} for ${subject}${again}: ${STEPS[kind][step]?.[1] ?? step}`);
  }

  finished(step: string, output: JsonObject): void {
    const { subject } = this.#work;
    const ending = Ending.safeParse(output.ending).data;
    const took = duration(Date.parse(this.#journal.now()) - this.#startedAt);
    this.#write(step, "finished", STEP_FINISHED, `Finished ${step} for ${subject} in ${took}${because(ending ? [ending.reason] : [])}`);
    for (const [kind, text] of resultTexts(output.data, this.#work)) this.#write(step, kind, kind, text);
    if (step === "record") this.#write(step, "job", JOB_FINISHED, this.#jobText(output));
  }

  parked(step: string, _kind: "approval" | "blocked", reason: string): void {
    this.#write(step, "parked", STEP_PARKED, `Paused ${step} for ${this.#work.subject}: ${reason}`);
  }

  #jobText(output: JsonObject): string {
    const { outcome, reason } = z.object({ outcome: z.string(), reason: z.string().default("") }).parse(output);
    return `Done with ${this.#work.subject}: ${outcome}${because(reason ? [reason] : [])}`;
  }

  #write(step: string, what: string, kind: string, message: string): void {
    const { threadId, repo, key, kind: job } = this.#work;
    const agent = STEPS[job][step]?.[0] ?? "system";
    const ref = key === undefined ? {} : { ref: key };
    this.#journal.write({ id: `${threadId}:${step}:${this.#attempt}:${what}`, kind, message, agent, repo, threadId, ...ref });
  }
}
