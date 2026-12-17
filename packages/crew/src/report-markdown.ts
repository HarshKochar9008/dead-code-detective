import type { Failure, Interruption, KeptFinding, Night, OpenDecision, Report, ReportedPr, Waiting } from "@dcd/contracts";
import { isReady } from "./report.ts";
import { count } from "./step-log.ts";
import { duration } from "./time.ts";

const MAX_LISTED = 40;
const MAX_TEXT = 300;
const MAX_SYMBOLS = 5;
/** Everything that Markdown, or a site that shows it, could take for more than plain text. */
const SPECIAL = /[\\`*_[\]<>~|&@#]|:\/\/|www\./;

/** One line without characters that control a terminal or turn the direction of the text. */
function oneLine(text: string): string {
  const clean = text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT)}...` : clean;
}

/** A code span, in which Markdown does nothing. Its fence is longer than any run of backticks in the text. */
function code(text: string): string {
  const line = oneLine(text) || "(empty)";
  const longest = Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = longest > 0 ? " " : "";
  return `${fence}${pad}${line}${pad}${fence}`;
}

/** Text that may come from a repository or a model. Only text that is nothing but a sentence stays outside of code. */
function said(text: string): string {
  return SPECIAL.test(text) ? code(text) : oneLine(text);
}

function sentence(text: string): string {
  return /[.!?`]$/.test(text) ? text : `${text}.`;
}

const because = (reasons: string[]): string => sentence(reasons.map(said).join("; ") || "No reason was stored");

function names(symbols: string[]): string {
  const more = symbols.length - MAX_SYMBOLS;
  const shown = symbols.slice(0, MAX_SYMBOLS).map(code).join(", ");
  return more > 0 ? `${shown} and ${more} more` : shown;
}

function place({ symbols, path, repo }: { symbols: string[]; path: string | null; repo: string }): string {
  const symbol = symbols.length > 0 ? `${names(symbols)} in ` : "";
  return path === null ? said(repo) : `${symbol}${code(path)} (${said(repo)})`;
}

function listed<Item>(items: Item[], lineOf: (item: Item) => string, none: string): string {
  if (items.length === 0) return none;
  const more = items.length - MAX_LISTED;
  return [...items.slice(0, MAX_LISTED).map((item) => `- ${lineOf(item)}`), ...(more > 0 ? [`- And ${more} more.`] : [])].join("\n");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const clock = (iso: string): string => iso.slice(11, 16);
const toTheSecond = (iso: string): string => iso.slice(11, 19);

function moment(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}, ${clock(iso)} UTC`;
}

function checksText(ok: boolean | null): string {
  if (ok === null) return "It is not checked yet.";
  return ok ? "The checks are as good as before." : "The checks are worse than before.";
}

function patchText(patch: OpenDecision["patch"]): string {
  if (!patch) return "There is no patch yet. The crew makes one after you approve.";
  return `The patch removes ${count(patch.removed, "line")} and adds ${patch.added}. ${checksText(patch.checksOk)}`;
}

function decisionLine(decision: OpenDecision, fake: boolean): string {
  const { confidence, reasons, patch, unitKey } = decision;
  const command = `npm run crew -- ${fake ? "--fakes " : ""}`;
  return [
    `${place(decision)}, ${confidence} confidence. ${because(reasons)} ${patchText(patch)}`,
    `  - To remove it: \`${command}--approve ${unitKey}\``,
    `  - To keep it: \`${command}--reject ${unitKey}\``,
  ].join("\n");
}

const GATES: Record<ReportedPr["gate"], string> = {
  passed: "SonarQube passed",
  failed: "SonarQube failed",
  pending: "no SonarQube result yet",
  "not-analysed": "SonarQube did not analyse it",
};

function prLine(pr: ReportedPr): string {
  const draft = pr.draft ? "a draft" : "open";
  const open = isReady(pr) ? "ready for review" : draft;
  return `#${pr.number} ${code(pr.path)} (${said(pr.repo)}): ${pr.state === "open" ? open : pr.state}, ${GATES[pr.gate]}. <${encodeURI(pr.url)}>`;
}

const CAUSES: Record<Interruption["cause"], string> = {
  killed: "the crew was killed or crashed",
  stopped: "a person stopped the crew",
  slept: "the computer probably slept",
};

function interruptionLine({ cause, from, to, ms, resumedAt }: Interruption): string {
  const next = resumedAt ? `It went on at ${said(resumedAt.step)}` : "There was no step to go on with";
  return `  - ${toTheSecond(from)} to ${toTheSecond(to)} UTC, ${duration(ms)}: ${CAUSES[cause]}. ${next}.`;
}

function nightLines(night: Night): string {
  const { startedAt, endsAt, endedAt, until, interruptions, patches, use, failedLooks } = night;
  const end = endedAt === null ? `It is still under way, and these figures go up to ${moment(until)}` : `It ended on ${moment(endedAt)}`;
  const planned = duration(Date.parse(endsAt) - Date.parse(startedAt));
  const down = interruptions.length > 0 ? `${interruptions.length}, ${duration(night.downMs)} in all` : "none";
  return [
    `- The shift started on ${moment(startedAt)}, for ${planned}. ${end}.`,
    `- Running: ${duration(night.runningMs)}. Busy: ${duration(night.busyMs)}. Idle: ${duration(night.idleMs)}.`,
    "- Busy means time inside steps, which includes waiting there for tools, the model and SonarQube.",
    `- Longest stretch without an interruption: ${duration(night.longestStretchMs)}.`,
    `- Interruptions: ${down}.`,
    ...interruptions.map(interruptionLine),
    `- Patches tested: ${patches.tested}. The checks were as good as before for ${patches.passed}, and worse for ${patches.failed}.`,
    `- Model calls: ${use.model.used} of at most ${use.model.cap}. Tirion runs: ${use.tirion.used} of at most ${use.tirion.cap}.`,
    ...(failedLooks > 0 ? [`- ${count(failedLooks, "look")} at GitHub or SonarQube failed. The log says why.`] : []),
  ].join("\n");
}

function keptLine({ symbol, path, repo, reasons }: KeptFinding): string {
  return `${place({ symbols: [symbol], path, repo })}: ${because(reasons)}`;
}

const PROBLEMS: Record<Failure["problem"], string> = {
  "validation-failed": "the checks got worse, so no pull request was opened",
  "audit-refused": "the Auditor refused the change",
  "patch-refused": "the patch was not acceptable",
  blocked: "blocked",
  error: "an error",
  "report-only": "nothing is removed here",
};

function failureLine(failure: Failure): string {
  return `${place(failure)}: ${PROBLEMS[failure.problem]}. ${because([failure.reason])}`;
}

function waitingLines({ units, fullRepos, budget, findings, repos }: Waiting, { use }: Night): string {
  const spent = { model: count(use.model.cap, "model call"), tirion: count(use.tirion.cap, "Tirion run") };
  const lines = [
    ...fullRepos.map(({ repo, open, cap }) => {
      return `${said(repo)} has ${count(open, "open pull request")}, and the crew opens no more than ${cap}. Merge or close some to go on.`;
    }),
    ...(budget.length > 0 ? [`The limit of ${budget.map((kind) => spent[kind]).join(" and ")} was reached. The rest waits for the next shift.`] : []),
    ...(findings > 0 ? [`${count(findings, "finding")} not worked through yet.`] : []),
    ...repos.map((repo) => `${said(repo)} was never surveyed.`),
    ...units.map((unit) => `${place(unit)}: ${because([unit.reason])}`),
  ];
  return listed(lines, (line) => line, "Nothing.");
}

function summary({ counts, repos, waiting, failures }: Report): string {
  const { found, kept, dead, replaced } = counts;
  const none = repos.some(({ commits }) => commits.length > 0)
    ? "The crew found no code that may be dead."
    : "No repository was surveyed in this shift, and no finding was investigated.";
  // A survey without a result found nothing only because it could not look.
  const unclear = waiting.repos.length > 0 || failures.length > 0;
  if (found === 0) return unclear && none.startsWith("The crew") ? "The crew has no findings. Not every look gave a result." : none;
  const rest = found - kept - dead;
  const again = replaced > 0 ? ` ${count(replaced, "more finding")} of this shift were looked at again since, and are not counted.` : "";
  return `The crew has ${count(found, "finding")}: ${kept} kept, ${dead} that may be dead, ${rest} without a verdict.${again}`;
}

/**
 * The report as text for a phone or a terminal. Names from a repository are always code, and so is every other text that
 * could be taken for Markdown.
 */
export function renderMarkdown(report: Report): string {
  const { fake, shiftId, repos, decisions, pullRequests, night, kept, failures, waiting, counts } = report;
  const are = (amount: number, noun: string) => `${count(amount, noun)} ${amount === 1 ? "is" : "are"}`;
  const log = `${fake ? "runs-fakes" : "runs"}/${shiftId}/log.txt`;
  const parts = [
    fake ? "# FAKE morning report: nothing here is real" : "# Morning report",
    `${repos.map(({ repo }) => said(repo)).join(", ")}. Written on ${moment(report.generatedAt)}.`,
    `${are(counts.readyPrs, "pull request")} ready for review. ${are(decisions.length, "change")} waiting for your decision.`,
    summary(report),
    `## Needs your decision: ${decisions.length}`,
    listed(decisions, (each) => decisionLine(each, fake), "Nothing."),
    `## Pull requests: ${pullRequests.length}`,
    listed(pullRequests, prLine, "None."),
    "## How the night went",
    nightLines(night),
    `## Kept: ${kept.length}`,
    listed(kept, keptLine, "Nothing."),
    `## Failed or blocked: ${failures.length}`,
    listed(failures, failureLine, "Nothing."),
    "## Waiting",
    waitingLines(waiting, night),
    `The full record is in ${code(log)}.`,
  ];
  return `${parts.join("\n\n")}\n`;
}
