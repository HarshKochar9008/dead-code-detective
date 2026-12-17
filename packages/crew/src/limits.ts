import { count } from "@dcd/contracts";
import type { Store, UseKind } from "@dcd/store";
import type { JsonObject } from "@future-agi/omega-core";
import { z } from "zod";
import type { CrewConfig } from "./config.ts";
import { BudgetError } from "./deps.ts";
import type { Journal } from "./journal.ts";
import { hasStarted } from "./step-log.ts";
import type { Work } from "./work.ts";
import { type JobKind, threadId } from "./workflows/steps.ts";

/** The steps that use a model or Tirion. */
const COSTLY: Record<JobKind, readonly string[]> = {
  survey: [],
  investigate: ["opinion"],
  cleanup: ["patch", "audit", "repatch"],
};

const OPEN_PR = "open_pr";
/** A unit waits before its freshness check, so that the check is still fresh when the pull request opens. */
const CAPPED: readonly string[] = ["freshness", OPEN_PR];

const NEXT_SHIFT = "Waits for the next shift";

/** Whether a job waits because of the budget, and not because something failed. */
export const waitsForBudget = (reason: string): boolean => reason.includes(`${NEXT_SHIFT}, because`);

const Moved = z.object({ data: z.object({ movedTo: z.string() }) });

/** Says which steps may not start now, because of the shift's budget or the number of open pull requests. */
export class Limits {
  readonly #store: Store;
  readonly #journal: Journal;
  readonly #config: CrewConfig;

  constructor(store: Store, journal: Journal, config: CrewConfig) {
    this.#store = store;
    this.#journal = journal;
    this.#config = config;
  }

  /** Why this step must wait, or undefined if it may start. `output` is what the step before it gave, if known. */
  hold(work: Work, step: string, output?: JsonObject): string | undefined {
    if (work.kind === "cleanup" && CAPPED.includes(step)) return this.#capReached(work);
    const isFree = step === "repatch" && output !== undefined && !Moved.safeParse(output).success;
    return COSTLY[work.kind].includes(step) && !isFree ? this.#budgetReached() : undefined;
  }

  /** Counts one request or run that is about to be made. Throws a BudgetError if this shift may make no more of them. */
  spend(kind: UseKind): void {
    const reason = this.#budgetReached(kind);
    if (reason !== undefined) throw new BudgetError(reason);
    this.#store.countUse(this.#journal.shiftId(), kind);
  }

  /** Looks at both kinds unless one is given: a new step waits for either, but one under way only for what it uses. */
  #budgetReached(only?: UseKind): string | undefined {
    const { maxModelCalls, maxTirionRuns } = this.#config;
    const shiftId = this.#journal.shiftId();
    const budgets = [
      { kind: "model", most: maxModelCalls, noun: "model call" },
      { kind: "tirion", most: maxTirionRuns, noun: "Tirion run" },
    ] as const;
    const reached = budgets
      .filter(({ kind, most }) => (only ?? kind) === kind && this.#store.use(shiftId, kind) >= most)
      .map(({ most, noun }) => count(most, noun))
      .join(" and ");
    if (reached === "") return undefined;
    this.#journal.write({
      id: `${shiftId}:budget.reached`,
      kind: "budget.reached",
      message: `This shift has used its ${reached}. No model or Tirion step starts before the next shift; surveys and tracing go on`,
    });
    return `${NEXT_SHIFT}, because this one has used its ${reached}`;
  }

  #capReached({ repo, key = "", subject, threadId: thread }: Work): string | undefined {
    const { maxOpenPrs } = this.#config;
    const opening = this.#opening(repo);
    // This unit was already allowed to open its pull request, and may have done so before it was interrupted.
    if (opening.includes(key)) return undefined;
    const open = this.#store.prs({ repo, state: "open" }).length + opening.length;
    if (open < maxOpenPrs) return undefined;
    this.#journal.write({
      id: `${this.#journal.shiftId()}:${thread}:pr-cap.reached`,
      kind: "pr-cap.reached",
      message: `${subject} waits: ${repo} has ${open} open crew pull requests, and ${maxOpenPrs} is the most allowed`,
      repo,
      ref: key,
      threadId: thread,
    });
    return `Waits until a pull request is closed or merged: the repository has ${open} open`;
  }

  /** The units that began to open a pull request, of which nothing is stored yet. */
  #opening(repo: string): string[] {
    const known = new Set(this.#store.prs({ repo }).map(({ unitKey }) => unitKey));
    return this.#store
      .units({ repo })
      .filter(({ key, state, commit }) => {
        if (state === "done" || known.has(key)) return false;
        return hasStarted(this.#store, threadId("cleanup", repo, commit, key), OPEN_PR);
      })
      .map(({ key }) => key);
  }
}
