import type { Failure, Report } from "./report.ts";
import { PROBLEM_WORDS, count, countAre } from "./words.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Stops named one by one before the rest is only counted, so the note stays short. */
const NAMED_STOPS = 3;

/** A duration as a voice says it, to the minute: "7 hours and 5 minutes". */
export function spokenDuration(ms: number): string {
  if (ms < MINUTE_MS) return "less than a minute";
  const hours = Math.floor(ms / HOUR_MS);
  const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  const parts = [hours > 0 ? count(hours, "hour") : "", minutes > 0 ? count(minutes, "minute") : ""];
  return parts.filter((part) => part !== "").join(" and ");
}

/** Text from a repository or a model, without the marks of Markdown and code that a voice would read out. */
function plain(text: string): string {
  return text.replaceAll(/[`*_#]/g, "");
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function stopText({ problem, repo, path, symbols }: Failure): string {
  const where = path === null ? fileName(repo) : fileName(path);
  // A whole unused file is named by its path, which `where` says already.
  const names = symbols.filter((symbol) => symbol !== path);
  const what = names.length > 0 ? `${names.join(", ")}, in ${where}` : where;
  return plain(`${what}: ${PROBLEM_WORDS[problem]}.`);
}

function nightOf({ night }: Report): string {
  const day = new Date(night.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  return `Morning, boss. Here is the case file for the night of ${day}.`;
}

function pullRequestText({ pullRequests, counts }: Report): string {
  if (pullRequests.length === 0) return "No arrests: I opened no pull requests.";
  const opened = `I opened ${count(pullRequests.length, "pull request")}.`;
  if (counts.readyPrs === 0) return `${opened} None is ready for review yet.`;
  const verb = counts.readyPrs === 1 ? "is" : "are";
  return `${opened} ${counts.readyPrs} ${verb} ready for your review.`;
}

function stopLines({ failures }: Report): string[] {
  if (failures.length === 0) return [];
  const head = failures.length === 1 ? "1 change was stopped for safety." : `${failures.length} changes were stopped for safety.`;
  const more = failures.length > NAMED_STOPS ? [`And ${failures.length - NAMED_STOPS} more, in the report.`] : [];
  return [head, ...failures.slice(0, NAMED_STOPS).map(stopText), ...more];
}

function nightLines({ night, waiting }: Report): string[] {
  const lines: string[] = [];
  const { interruptions, downMs, busyMs, idleMs, runningMs, use } = night;
  if (interruptions.length > 0) {
    const times = interruptions.length === 1 ? "once" : `${interruptions.length} times`;
    lines.push(`I went down ${times}, for ${spokenDuration(downMs)} in all, and picked up where I left off.`);
  }
  if (idleMs > busyMs) lines.push(`I was busy for ${spokenDuration(busyMs)} of ${spokenDuration(runningMs)}. The rest was waiting.`);
  lines.push(`I used ${use.model.used} of ${count(use.model.cap, "model call")}, and ${use.tirion.used} of ${count(use.tirion.cap, "Tirion run")}.`);
  if (waiting.budget.length > 0) {
    const names = { model: "model calls", tirion: "Tirion runs" };
    lines.push(`I hit the limit of ${waiting.budget.map((kind) => names[kind]).join(" and ")}. The rest waits for the next shift.`);
  }
  return lines;
}

function findingLine({ counts: { found, kept, dead, replaced } }: Report): string {
  if (found === 0) return "No suspects tonight.";
  const again = replaced > 0 ? ` ${replaced} more were looked at again since, and are not counted here.` : "";
  return `${count(found, "suspect")}. ${kept} had an alibi: something still uses them. ${dead} had none.${again}`;
}

/**
 * The morning report as sentences for a voice, the bad news first. Every number comes from the report, which counts
 * stored rows and events, so the voice can say nothing that the written report does not.
 */
export function voiceScript(report: Report): string[] {
  const { decisions, fake } = report;
  return [
    nightOf(report),
    ...(fake ? ["This was a practice run with fakes. Nothing in it is real."] : []),
    pullRequestText(report),
    ...stopLines(report),
    ...nightLines(report),
    findingLine(report),
    ...(decisions.length > 0 ? [`${countAre(decisions.length, "case")} waiting on your desk. Approve or reject them in the dashboard.`] : []),
    "I never merge, and I never touch your main branch. The full record is in the log.",
  ];
}
