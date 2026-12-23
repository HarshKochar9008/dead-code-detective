import {
  CAUSE_WORDS,
  type Failure,
  type Interruption,
  type KeptFinding,
  type Night,
  type OpenDecision,
  PROBLEM_WORDS,
  type Report,
  type ReportedPr,
  budgetText,
  checksText,
  count,
  duration,
  foundText,
  fullRepoText,
  headlineText,
  prState,
} from "@dcd/contracts";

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

function prLine(pr: ReportedPr): string {
  return `#${pr.number} ${code(pr.path)} (${said(pr.repo)}): ${prState(pr)}. <${encodeURI(pr.url)}>`;
}

function interruptionLine({ cause, from, to, ms, resumedAt }: Interruption): string {
  const next = resumedAt ? `It went on at ${said(resumedAt.step)}` : "There was no step to go on with";
  return `  - ${toTheSecond(from)} to ${toTheSecond(to)} UTC, ${duration(ms)}: ${CAUSE_WORDS[cause]}. ${next}.`;
}

function nightLines(night: Night): string {
  const { startedAt, endsAt, endedAt, until, interruptions, patches, use, failedLooks } = night;
  const end = endedAt === null ? `still under way, figures up to ${moment(until)}` : `ended ${moment(endedAt)}`;
  const planned = duration(Date.parse(endsAt) - Date.parse(startedAt));
  const down = interruptions.length > 0 ? `${interruptions.length}, ${duration(night.downMs)} in all` : "none";
  return [
    `- Started ${moment(startedAt)} for ${planned}; ${end}.`,
    `- Running ${duration(night.runningMs)}, busy ${duration(night.busyMs)} (inside steps, waits included), idle ${duration(night.idleMs)}.`,
    `- Longest stretch without an interruption: ${duration(night.longestStretchMs)}. Interruptions: ${down}.`,
    ...interruptions.map(interruptionLine),
    ...(patches.tested > 0 ? [`- Patches tested: ${patches.tested}. As good as before: ${patches.passed}. Worse: ${patches.failed}.`] : []),
    `- Model calls ${use.model.used} of ${use.model.cap} · Tirion runs ${use.tirion.used} of ${use.tirion.cap}.`,
    ...(failedLooks > 0 ? [`- ${count(failedLooks, "look")} at GitHub or SonarQube failed. The log says why.`] : []),
  ].join("\n");
}

function keptLine({ symbol, path, repo, reasons }: KeptFinding): string {
  return `${place({ symbols: [symbol], path, repo })}: ${because(reasons)}`;
}

function failureLine(failure: Failure): string {
  return `${place(failure)}: ${PROBLEM_WORDS[failure.problem]}. ${because([failure.reason])}`;
}

function waitingLines(report: Report): string {
  const { units, fullRepos, findings, repos } = report.waiting;
  const budget = budgetText(report);
  const lines = [
    ...fullRepos.map((full) => `${said(full.repo)} ${fullRepoText(full)}`),
    ...(budget ? [budget] : []),
    ...(findings > 0 ? [`${count(findings, "finding")} not worked through yet.`] : []),
    ...repos.map((repo) => `${said(repo)} was never surveyed.`),
    ...units.map((unit) => `${place(unit)}: ${because([unit.reason])}`),
  ];
  return listed(lines, (line) => line, "");
}

/** A section only when it holds something: an empty one is a line to read for nothing. */
function section(title: string, body: string): string[] {
  return body === "" ? [] : [title, body];
}

/**
 * The report as text for a phone or a terminal. Names from a repository are always code, and so is every other text that
 * could be taken for Markdown.
 */
export function renderMarkdown(report: Report): string {
  const { fake, shiftId, repos, decisions, pullRequests, night, kept, failures, counts } = report;
  const log = `${fake ? "runs-fakes" : "runs"}/${shiftId}/log.txt`;
  const state = night.endedAt === null ? "still under way" : "finished";
  const parts = [
    fake ? "# FAKE morning report: nothing here is real" : "# Morning report",
    `${repos.map(({ repo }) => said(repo)).join(", ") || "No repository"} · night of ${moment(night.startedAt)} · ${state}`,
    `**${headlineText(report)}** ${foundText(report)}`,
    `Flagged ${counts.found} · In use ${counts.kept} · May be unused ${counts.dead} · Needs you ${decisions.length} · PRs ready ${counts.readyPrs}`,
    ...section(`## Stopped for safety: ${failures.length}`, listed(failures, failureLine, "")),
    ...section(`## Needs your decision: ${decisions.length}`, listed(decisions, (each) => decisionLine(each, fake), "")),
    ...section(`## Pull requests: ${pullRequests.length}`, listed(pullRequests, prLine, "")),
    ...section("## Waiting", waitingLines(report)),
    ...section(`## Kept: ${kept.length}`, listed(kept, keptLine, "")),
    "## The night",
    nightLines(night),
    `Written ${moment(report.generatedAt)}. Every step is in ${code(log)}.`,
  ];
  return `${parts.join("\n\n")}\n`;
}
