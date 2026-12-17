import {
  CAUSE_WORDS,
  type Night,
  type OpenDecision,
  PROBLEM_WORDS,
  type Report,
  budgetText,
  checksText,
  count,
  countAre,
  duration,
  foundText,
  fullRepoText,
  prState,
} from "@dcd/contracts/browser";
import { type ReactNode, useCallback } from "react";
import { api } from "../api.ts";
import { useResource } from "../live.tsx";
import { findingHref } from "../route.ts";
import { Code, ConfidenceMark, Facts, Link, Loaded, PrLink, Section, clockOf, momentOf } from "../ui.tsx";

function List<Item>({ items, none, children }: Readonly<{ items: Item[]; none: string; children: (item: Item) => ReactNode }>) {
  if (items.length === 0) return <p>{none}</p>;
  return <ul>{items.map(children)}</ul>;
}

function Place({ symbols, path, repo }: Readonly<{ symbols: string[]; path: string | null; repo: string }>) {
  return (
    <span>
      {symbols.length > 0 && <Code>{symbols.join(", ")}</Code>}
      <span className="block font-mono text-sm text-muted">
        {path ?? ""} {path ? "in " : ""}
        {repo}
      </span>
    </span>
  );
}

/** Ends with a full stop, so that the next sentence does not run on from it. */
function sentence(text: string): string {
  return text === "" || /[.!?]$/.test(text) ? text : `${text}.`;
}

function patchText(patch: OpenDecision["patch"]): string {
  if (!patch) return "No patch yet. The crew makes one after you approve.";
  return `The patch removes ${count(patch.removed, "line")} and adds ${patch.added}. ${checksText(patch.checksOk)}`;
}

function DecisionItem({ decision }: Readonly<{ decision: OpenDecision }>) {
  const first = decision.findingKeys[0];
  return (
    <li className="grid gap-2 border-b border-line py-3 md:grid-cols-[2fr_2fr_auto_auto] md:gap-6">
      <Place {...decision} />
      <span>
        {sentence(decision.reasons.join("; "))} {patchText(decision.patch)}
      </span>
      <ConfidenceMark confidence={decision.confidence} />
      {first && (
        <Link href={findingHref(decision.repo, first)} className="text-accent">
          Review <span className="sr-only">{decision.symbols.join(", ")}</span>
        </Link>
      )}
    </li>
  );
}

function NightFacts({ night }: Readonly<{ night: Night }>) {
  const { startedAt, endsAt, endedAt, until, interruptions, patches, use, failedLooks } = night;
  const end = endedAt === null ? `Still under way. The figures go up to ${clockOf(until)}.` : `Ended at ${momentOf(endedAt)}.`;
  const rows: [string, ReactNode][] = [
    ["Shift", `Started at ${momentOf(startedAt)}, for ${duration(Date.parse(endsAt) - Date.parse(startedAt))}. ${end}`],
    ["Running", duration(night.runningMs)],
    ["Busy", `${duration(night.busyMs)}, time inside steps, including waits for tools, the model and SonarQube`],
    ["Idle", duration(night.idleMs)],
    ["Longest stretch", duration(night.longestStretchMs)],
    [
      "Interruptions",
      interruptions.length === 0 ? (
        "None"
      ) : (
        <ul key="i">
          {interruptions.map(({ cause, from, to, ms, resumedAt }) => (
            <li key={from}>
              {clockOf(from, true)} to {clockOf(to, true)}, {duration(ms)}: {CAUSE_WORDS[cause]}.{" "}
              {resumedAt ? `It went on at ${resumedAt.step}.` : "There was no step to go on with."}
            </li>
          ))}
        </ul>
      ),
    ],
    ["Patches tested", `${patches.tested}: as good as before for ${patches.passed}, worse for ${patches.failed}`],
    ["Model calls", `${use.model.used} of ${use.model.cap}`],
    ["Tirion runs", `${use.tirion.used} of ${use.tirion.cap}`],
  ];
  if (failedLooks > 0) rows.push(["Failed looks", `${count(failedLooks, "look")} at GitHub or SonarQube failed. The log says why.`]);
  return <Facts rows={rows} />;
}

function Waiting({ report }: Readonly<{ report: Report }>) {
  const { units, fullRepos, findings, repos } = report.waiting;
  const budget = budgetText(report);
  const lines: ReactNode[] = [
    ...fullRepos.map((full) => (
      <>
        <Code>{full.repo}</Code> {fullRepoText(full)}
      </>
    )),
    ...(budget ? [budget] : []),
    ...(findings > 0 ? [`${count(findings, "finding")} not worked through yet.`] : []),
    ...repos.map((repo) => (
      <>
        <Code>{repo}</Code> was never surveyed.
      </>
    )),
    ...units.map((unit) => (
      <>
        <Place {...unit} /> {unit.reason}
      </>
    )),
  ];
  return (
    <List items={lines.map((line, place) => ({ line, place }))} none="Nothing.">
      {({ line, place }) => (
        <li key={place} className="border-b border-line py-2">
          {line}
        </li>
      )}
    </List>
  );
}

function Body({ report }: Readonly<{ report: Report }>) {
  const { fake, shiftId, repos, decisions, pullRequests, night, kept, failures, counts } = report;
  return (
    <>
      <p className="text-muted">
        {repos.map(({ repo }) => repo).join(", ")}. Written at {momentOf(report.generatedAt)}.
      </p>
      <h1 className="mt-2">
        {fake && "FAKE: "}
        {countAre(counts.readyPrs, "pull request")} ready for review. {countAre(decisions.length, "change")} waiting for your decision.
      </h1>
      <p className="mt-4 text-lg">{foundText(report)}</p>
      <div className="grid gap-x-12 lg:grid-cols-[3fr_2fr]">
        <Section title={`Needs your decision: ${decisions.length}`}>
          <List items={decisions} none="Nothing.">
            {(decision) => <DecisionItem key={decision.unitKey} decision={decision} />}
          </List>
        </Section>
        <div>
          <Section title={`Pull requests: ${pullRequests.length}`}>
            <List items={pullRequests} none="None.">
              {(pr) => (
                <li key={pr.url} className="grid grid-cols-[auto_1fr] gap-x-4 border-b border-line py-2">
                  <PrLink number={pr.number} url={pr.url} />
                  <span>
                    <Code>{pr.path}</Code> in {pr.repo}: {prState(pr)}
                  </span>
                </li>
              )}
            </List>
          </Section>
          <Section title="How the night went">
            <NightFacts night={night} />
          </Section>
        </div>
      </div>
      <Section title={`Kept: ${kept.length}`}>
        <List items={kept} none="Nothing.">
          {(item) => (
            <li key={item.key} className="border-b border-line py-2">
              <Place symbols={[item.symbol]} path={item.path} repo={item.repo} /> {item.reasons.join("; ") || "No reason was stored."}
            </li>
          )}
        </List>
      </Section>
      <Section title={`Failed or blocked: ${failures.length}`}>
        <List items={failures} none="Nothing.">
          {(failure) => (
            <li key={`${failure.repo}-${failure.path}-${failure.symbols.join()}-${failure.problem}`} className="border-b border-line py-2">
              <Place {...failure} /> {PROBLEM_WORDS[failure.problem]}. {failure.reason}
            </li>
          )}
        </List>
      </Section>
      <Section title="Waiting">
        <Waiting report={report} />
      </Section>
      <Section title="Full record">
        <p>
          <Code>{`${fake ? "runs-fakes" : "runs"}/${shiftId}/log.txt`}</Code>
        </p>
      </Section>
    </>
  );
}

export function MorningReport({ shiftId }: Readonly<{ shiftId: string }>) {
  const load = useCallback(() => api.report(shiftId), [shiftId]);
  const report = useResource(load, `report-${shiftId}`);
  return (
    <Loaded resource={report} what="the morning report">
      {(data) => <Body report={data} />}
    </Loaded>
  );
}
