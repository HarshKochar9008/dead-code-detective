import {
  CAUSE_WORDS,
  type Night,
  type OpenDecision,
  PROBLEM_WORDS,
  type Report,
  type ReportedPr,
  budgetText,
  checksText,
  count,
  countAre,
  duration,
  foundText,
  fullRepoText,
  isReady,
  prState,
} from "@dcd/contracts/browser";
import { type ReactNode, useCallback } from "react";
import { api } from "../api.ts";
import { useResource } from "../live.tsx";
import { findingHref } from "../route.ts";
import { ActionLink, Badge, Code, ConfidenceMark, Dot, Facts, FileTile, Honeycomb, Metric, PartsBar, PrLink, Loaded, Section, type Tone, clockOf, momentOf, percent } from "../ui.tsx";

/** Beyond this many, a list folds the rest away, so that one long list does not push the report down. */
const FOLDED = 3;

/** A list whose items beyond `shown` are folded away. */
function List<Item>({ items, none, shown = Infinity, children }: Readonly<{ items: Item[]; none: string; shown?: number; children: (item: Item) => ReactNode }>) {
  if (items.length === 0) return <p className="caption">{none}</p>;
  const rest = items.slice(shown);
  return (
    <>
      <ul>{items.slice(0, shown).map(children)}</ul>
      {rest.length > 0 && (
        <details className="mt-2">
          <summary className="py-2 text-sm font-medium underline decoration-line-strong underline-offset-4">Show {rest.length} more</summary>
          <ul>{rest.map(children)}</ul>
        </details>
      )}
    </>
  );
}

function Place({ symbols, path, repo }: Readonly<{ symbols: string[]; path: string | null; repo: string }>) {
  return (
    <span className="flex min-w-0 items-center gap-4">
      <FileTile path={path ?? ""} />
      <span className="min-w-0">
        {symbols.length > 0 && <span className="block truncate font-medium">{symbols.join(", ")}</span>}
        <span className="caption block truncate">
          {path ?? ""}
          {path ? " · " : ""}
          {repo}
        </span>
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

const ITEM = "py-3";

function DecisionItem({ decision }: Readonly<{ decision: OpenDecision }>) {
  const first = decision.findingKeys[0];
  return (
    <li className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 ${ITEM}`}>
      <Place {...decision} />
      <span className="flex items-center gap-2">
        <ConfidenceMark confidence={decision.confidence} compact />
        {first && (
          <ActionLink href={findingHref(decision.repo, first)}>
            Review <span className="sr-only">{decision.symbols.join(", ")}</span>
          </ActionLink>
        )}
      </span>
      <p className="caption col-span-2 pl-14">
        {sentence(decision.reasons.join("; "))} {patchText(decision.patch)}
      </p>
    </li>
  );
}

const GATE_TONES: Record<ReportedPr["gate"], Tone> = { passed: "success", failed: "critical", pending: "neutral", "not-analysed": "warning" };

function PrItem({ pr }: Readonly<{ pr: ReportedPr }>) {
  return (
    <li className={`grid items-center gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto] ${ITEM}`}>
      <Place symbols={pr.symbols} path={pr.path} repo={pr.repo} />
      <span className="flex flex-wrap items-center gap-3 pl-14 text-sm sm:pl-0">
        <Badge tone={isReady(pr) ? "success" : GATE_TONES[pr.gate]} dot>
          {prState(pr)}
        </Badge>
        <PrLink number={pr.number} url={pr.url} />
      </span>
    </li>
  );
}

function NightFacts({ night }: Readonly<{ night: Night }>) {
  const { startedAt, endsAt, endedAt, until, interruptions, use, failedLooks } = night;
  const end = endedAt === null ? `Still under way. The figures go up to ${clockOf(until)}.` : `Ended at ${momentOf(endedAt)}.`;
  const rows: [string, ReactNode][] = [
    ["Shift", `Started at ${momentOf(startedAt)}, for ${duration(Date.parse(endsAt) - Date.parse(startedAt))}. ${end}`],
    ["Running", duration(night.runningMs)],
    ["Busy", `${duration(night.busyMs)} inside steps, with waits for tools, the model and SonarQube`],
    ["Idle", duration(night.idleMs)],
    ["Longest stretch", duration(night.longestStretchMs)],
    [
      "Interruptions",
      interruptions.length === 0 ? (
        "None"
      ) : (
        <ul key="i" className="space-y-1">
          {interruptions.map(({ cause, from, to, ms, resumedAt }) => (
            <li key={from}>
              {clockOf(from, true)} to {clockOf(to, true)}, {duration(ms)}: {CAUSE_WORDS[cause]}.{" "}
              {resumedAt ? `It went on at ${resumedAt.step}.` : "There was no step to go on with."}
            </li>
          ))}
        </ul>
      ),
    ],
    ["Model calls", `${use.model.used} of ${use.model.cap}`],
    ["Tirion runs", `${use.tirion.used} of ${use.tirion.cap}`],
  ];
  if (failedLooks > 0) rows.push(["Failed looks", `${count(failedLooks, "look")} at GitHub or SonarQube failed. The log says why.`]);
  return <Facts rows={rows} />;
}

interface Step {
  tone: Tone;
  text: ReactNode;
}

/** What a person can do next, most urgent first. Every line comes from the report itself. */
function nextSteps(report: Report): Step[] {
  const { failures, decisions, counts, waiting } = report;
  const budget = budgetText(report);
  const steps: (Step | false)[] = [
    failures.length > 0 && { tone: "critical", text: `Look at ${count(failures.length, "change")} that failed or were blocked, under Critical.` },
    decisions.length > 0 && { tone: "warning", text: `Review ${count(decisions.length, "change")} waiting for your decision.` },
    counts.readyPrs > 0 && { tone: "success", text: `${countAre(counts.readyPrs, "pull request")} ready for review on GitHub.` },
    ...waiting.fullRepos.map(
      (full): Step => ({
        tone: "warning",
        text: (
          <>
            <Code>{full.repo}</Code> {fullRepoText(full)}
          </>
        ),
      }),
    ),
    budget !== "" && { tone: "warning", text: budget },
    waiting.findings > 0 && { tone: "neutral", text: `${count(waiting.findings, "finding")} not worked through yet.` },
    ...waiting.repos.map(
      (repo): Step => ({
        tone: "neutral",
        text: (
          <>
            <Code>{repo}</Code> was never surveyed.
          </>
        ),
      }),
    ),
  ];
  return steps.filter((step): step is Step => step !== false);
}

function NextSteps({ report }: Readonly<{ report: Report }>) {
  const steps = nextSteps(report).map((step, place) => ({ ...step, place }));
  return (
    <section aria-labelledby="next-steps" className="rounded-lg bg-soft p-6">
      <h2 id="next-steps">Next steps</h2>
      {steps.length === 0 ? (
        <p className="mt-3 text-sm">Nothing needs you. The crew goes on at the next shift.</p>
      ) : (
        <ol className="mt-4 space-y-3 text-sm">
          {steps.map((step) => (
            <li key={step.place} className="flex gap-3">
              <span className="mt-1.5">
                <Dot tone={step.tone} />
              </span>
              <span>{step.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Summary({ report }: Readonly<{ report: Report }>) {
  const { fake, shiftId, repos, decisions, night, counts } = report;
  const ended = night.endedAt !== null;
  return (
    <header>
      <h1 className="max-w-4xl">
        {fake && "FAKE: "}
        {countAre(counts.readyPrs, "pull request")} ready for review. {countAre(decisions.length, "change")} waiting for your decision.
      </h1>
      <p className="caption mt-2">{foundText(report)}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Badge tone={ended ? "success" : "info"} dot>
          {ended ? "Shift complete" : "Still under way"}
        </Badge>
        {night.interruptions.length > 0 && (
          <Badge tone="warning" dot>
            {count(night.interruptions.length, "interruption")}
          </Badge>
        )}
        {repos.map(({ repo }) => (
          <Badge key={repo}>{repo}</Badge>
        ))}
        <span className="caption ml-1">
          Shift {shiftId}, written at {momentOf(report.generatedAt)}.
        </span>
      </div>
    </header>
  );
}

function Overview({ report }: Readonly<{ report: Report }>) {
  const { counts, night } = report;
  const { tested, passed, failed } = night.patches;
  return (
    <div className="mt-10 grid gap-x-16 gap-y-8 border-b border-line pb-10 lg:grid-cols-[auto_1fr] lg:items-end">
      <div>
        <p className="display text-[4.5rem] leading-[0.9] sm:text-[5.5rem]">{counts.readyPrs}</p>
        <p className="caption mt-3 text-base">{counts.readyPrs === 1 ? "pull request" : "pull requests"} ready for review</p>
      </div>
      <div>
        <p className="mb-4 text-[0.9375rem]">
          <span className={`display text-2xl ${failed > 0 ? "text-warning-ink" : "text-success-ink"}`}>
            {passed}/{tested}
          </span>{" "}
          <span className="text-muted">patches kept the checks as good as before</span>
        </p>
        <PartsBar
          label="Patches tested"
          parts={[
            { value: passed, label: "as good as before", tone: "success" },
            { value: failed, label: "worse", tone: "critical" },
          ]}
        />
      </div>
    </div>
  );
}

function share(part: number, whole: number): number | null {
  return whole > 0 ? percent(part, whole) : null;
}

function AtAGlance({ report }: Readonly<{ report: Report }>) {
  const { counts, night, pullRequests } = report;
  return (
    <Section title="The night at a glance">
      <Honeycomb
        label="Shares of the patches, the findings, the pull requests, the time and the budget"
        cells={[
          { label: "Checks held", value: share(night.patches.passed, night.patches.tested) },
          { label: "Kept", value: share(counts.kept, counts.found) },
          { label: "PRs ready", value: share(counts.readyPrs, pullRequests.length) },
          { label: "Model calls left", value: share(night.use.model.cap - night.use.model.used, night.use.model.cap) },
          { label: "Time busy", value: share(night.busyMs, night.runningMs) },
          { label: "Potentially dead", value: share(counts.dead, counts.found) },
        ]}
      />
    </Section>
  );
}

function Figures({ report }: Readonly<{ report: Report }>) {
  const { counts, decisions } = report;
  const patched = decisions.filter(({ patch }) => patch !== null);
  const removable = patched.reduce((sum, { patch }) => sum + (patch?.removed ?? 0), 0);
  return (
    <ul aria-label="Shift figures" className="grid grid-cols-2 gap-y-6 border-b border-line py-8 md:grid-cols-4 md:divide-x md:divide-line md:[&>li]:px-8 md:[&>li:first-child]:pl-0">
      <li>
        <Metric value={counts.dead} label="Potentially dead" hint={`${counts.found} found`} tone="warning" />
      </li>
      <li>
        <Metric value={removable} label="Lines ready to remove" hint={`from ${count(patched.length, "change")}`} />
      </li>
      <li>
        <Metric value={decisions.length} label="Pending reviews" hint="need your decision" tone={decisions.length > 0 ? "critical" : "neutral"} />
      </li>
      <li>
        <Metric value={counts.kept} label="Kept" hint="safe to ignore" tone="success" />
      </li>
    </ul>
  );
}

type CriticalItem = { failure: Report["failures"][number] } | { pr: ReportedPr };

function CriticalRow({ item }: Readonly<{ item: CriticalItem }>) {
  if ("failure" in item) {
    const { failure } = item;
    return (
      <li className={ITEM}>
        <Place {...failure} />
        <p className="mt-1 pl-14 text-sm text-critical-ink">
          {PROBLEM_WORDS[failure.problem]}. {failure.reason}
        </p>
      </li>
    );
  }
  return (
    <li className={ITEM}>
      <Place symbols={item.pr.symbols} path={item.pr.path} repo={item.pr.repo} />
      <p className="mt-1 pl-14 text-sm text-critical-ink">SonarQube failed on pull request #{item.pr.number}.</p>
    </li>
  );
}

const criticalKey = (item: CriticalItem): string =>
  "failure" in item ? `${item.failure.repo}-${item.failure.path}-${item.failure.symbols.join()}-${item.failure.problem}` : item.pr.url;

function Body({ report }: Readonly<{ report: Report }>) {
  const { fake, shiftId, decisions, pullRequests, night, kept, failures, waiting } = report;
  const gateFailed = pullRequests.filter(({ gate, state }) => gate === "failed" && state === "open");
  const critical: CriticalItem[] = [...failures.map((failure) => ({ failure })), ...gateFailed.map((pr) => ({ pr }))];
  return (
    <>
      <Summary report={report} />
      <Overview report={report} />
      <Figures report={report} />
      <div className="grid gap-x-12 gap-y-12 pt-10 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_1fr] lg:gap-y-0">
        <div className="space-y-12 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          <Section title="Critical" count={critical.length} note="failed, blocked or refused by SonarQube">
            <List items={critical} none="Nothing failed.">
              {(item) => <CriticalRow key={criticalKey(item)} item={item} />}
            </List>
          </Section>
          <Section title="Needs review" count={decisions.length} note="approve or keep each change">
            <List items={decisions} none="Nothing waits for your decision.">
              {(decision) => <DecisionItem key={decision.unitKey} decision={decision} />}
            </List>
          </Section>
          <Section title="Pull requests" count={pullRequests.length} note="drafts on GitHub">
            <List items={pullRequests} none="None.">
              {(pr) => <PrItem key={pr.url} pr={pr} />}
            </List>
          </Section>
          <Section title="Safe to ignore" count={kept.length} note="the evidence or a person says they are in use">
            <List items={kept} none="Nothing." shown={FOLDED}>
              {(item) => (
                <li key={item.key} className={`grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 ${ITEM}`}>
                  <Place symbols={[item.symbol]} path={item.path} repo={item.repo} />
                  <span className="caption">{item.reasons.join("; ") || "No reason was stored."}</span>
                </li>
              )}
            </List>
          </Section>
          {waiting.units.length > 0 && (
            <Section title="Waiting" count={waiting.units.length}>
              <List items={waiting.units} none="Nothing." shown={FOLDED}>
                {(unit) => (
                  <li key={unit.unitKey} className={ITEM}>
                    <Place {...unit} />
                    <p className="caption mt-1 pl-14">{unit.reason}</p>
                  </li>
                )}
              </List>
            </Section>
          )}
        </div>
        <div className="order-first lg:order-none lg:col-start-2 lg:row-start-1 lg:border-l lg:border-line lg:pl-12">
          <NextSteps report={report} />
        </div>
        <div className="space-y-10 lg:col-start-2 lg:row-start-2 lg:border-l lg:border-line lg:pt-10 lg:pl-12">
          <AtAGlance report={report} />
          <Section title="How the night went">
            <NightFacts night={night} />
          </Section>
          <Section title="Full record">
            <p className="text-sm">
              <Code>{`${fake ? "runs-fakes" : "runs"}/${shiftId}/log.txt`}</Code>
            </p>
          </Section>
        </div>
      </div>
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
