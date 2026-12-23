import type { Failure, Interruption, Report, ReportedPr } from "./report.ts";

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

/** A duration for people, such as "4 min 12 s". */
export function duration(ms: number): string {
  if (ms < SECOND_MS) return "less than a second";
  const hours = Math.floor(ms / HOUR_MS);
  const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  const seconds = Math.floor((ms % MINUTE_MS) / SECOND_MS);
  if (hours > 0) return `${hours} h ${minutes} min`;
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

/** "1 line", "2 lines". */
export function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

/** "1 line is", "2 lines are". */
export function countAre(amount: number, noun: string): string {
  return `${count(amount, noun)} ${amount === 1 ? "is" : "are"}`;
}

/** Open, out of draft and passed by SonarQube. */
export function isReady({ state, draft, gate }: Pick<ReportedPr, "state" | "draft" | "gate">): boolean {
  return state === "open" && !draft && gate === "passed";
}

export const GATE_WORDS: Record<ReportedPr["gate"], string> = {
  passed: "SonarQube passed",
  failed: "SonarQube failed",
  pending: "no SonarQube result yet",
  "not-analysed": "SonarQube did not analyse it",
};

/** Where a pull request stands, such as "a draft, SonarQube failed". */
export function prState(pr: Pick<ReportedPr, "state" | "draft" | "gate">): string {
  const draft = pr.draft ? "a draft" : "open";
  const open = isReady(pr) ? "ready for review" : draft;
  return `${pr.state === "open" ? open : pr.state}, ${GATE_WORDS[pr.gate]}`;
}

export const CAUSE_WORDS: Record<Interruption["cause"], string> = {
  killed: "the crew was killed or crashed",
  stopped: "a person stopped the crew",
  slept: "the computer probably slept",
};

export const PROBLEM_WORDS: Record<Failure["problem"], string> = {
  "validation-failed": "the checks got worse, so no pull request was opened",
  "audit-refused": "the Auditor refused the change",
  "patch-refused": "the patch was not acceptable",
  blocked: "blocked",
  error: "an error",
  "report-only": "nothing is removed here",
};

/** How a tested patch compares with the code before it. Null while it is not tested. */
export function checksText(ok: boolean | null): string {
  if (ok === null) return "It is not checked yet.";
  return ok ? "The checks are as good as before." : "The checks are worse than before.";
}

/** The first thing to say about a shift: what is ready, what waits, or that nothing needs anyone. */
export function headlineText({ counts, decisions, failures }: Report): string {
  const parts = [
    counts.readyPrs > 0 && `${countAre(counts.readyPrs, "pull request")} ready for review.`,
    decisions.length > 0 && `${countAre(decisions.length, "change")} waiting for your decision.`,
  ].filter((part): part is string => part !== false);
  if (parts.length > 0) return parts.join(" ");
  return failures.length > 0 ? "Nothing is ready yet, and some changes were stopped." : "All clear. Nothing needs you this morning.";
}

/** What the crew found in one shift, in a sentence or two. */
export function foundText({ counts, repos, waiting, failures }: Report): string {
  const { found, kept, dead, replaced } = counts;
  if (found > 0) {
    const rest = found - kept - dead;
    const again = replaced > 0 ? ` ${count(replaced, "more finding")} of this shift were looked at again since, and are not counted.` : "";
    return `The crew has ${count(found, "finding")}: ${kept} kept, ${dead} that may be dead, ${rest} without a verdict.${again}`;
  }
  if (!repos.some(({ commits }) => commits.length > 0)) {
    return "No repository was surveyed in this shift, and no finding was investigated.";
  }
  // A survey without a result found nothing only because it could not look.
  const isUnclear = waiting.repos.length > 0 || failures.length > 0;
  return isUnclear ? "The crew has no findings. Not every look gave a result." : "The crew found no code that may be dead.";
}

/** The limits that a shift has reached. Empty if it has reached none. */
export function budgetText({ waiting: { budget }, night: { use } }: Report): string {
  const spent = { model: count(use.model.cap, "model call"), tirion: count(use.tirion.cap, "Tirion run") };
  if (budget.length === 0) return "";
  return `The limit of ${budget.map((kind) => spent[kind]).join(" and ")} was reached. The rest waits for the next shift.`;
}

/** What a person can do about a repository with as many open pull requests as the crew may open. */
export function fullRepoText({ open, cap }: Report["waiting"]["fullRepos"][number]): string {
  return `has ${count(open, "open pull request")}, and the crew opens no more than ${cap}. Merge or close some to go on.`;
}
