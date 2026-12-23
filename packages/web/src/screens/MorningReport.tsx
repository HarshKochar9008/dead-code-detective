import {
  CAUSE_WORDS,
  type Night,
  type OpenDecision,
  type Report,
  type ReportedPr,
  budgetText,
  checksText,
  count,
  countAre,
  duration,
  foundText,
  headlineText,
  fullRepoText,
  isReady,
  prState,
} from "@dcd/contracts/browser";
import { type ReactNode, useCallback, useState } from "react";
import { api } from "../api.ts";
import { useResource } from "../live.tsx";
import { findingHref } from "../route.ts";
import { Listen } from "./Listen.tsx";
import { ActionLink, Badge, clockOf, Code, ConfidenceMark, Dot, Facts, Fold, Icon, Link, Loaded, Meter, momentOf, Place, plain, PrLink, Row, Rows, Section, Segmented, sentence, shortRepo, type Stage, Stages, type Tone } from "../ui.tsx";

/** Beyond this many, a list folds the rest away, so that one long list does not push the report down. */
const FOLDED = 5;

/** A list whose items beyond `shown` are folded away. */
function List<Item>({ items, none, shown = FOLDED, children }: Readonly<{ items: Item[]; none: string; shown?: number; children: (item: Item) => ReactNode }>) {
  if (items.length === 0) return <p className="text-xs text-muted">{none}</p>;
  const rest = items.slice(shown);
  return (
    <>
      <Rows>{items.slice(0, shown).map(children)}</Rows>
      {rest.length > 0 && (
        <Fold summary={`Show ${rest.length} more`} className="mt-2">
          <Rows>{rest.map(children)}</Rows>
        </Fold>
      )}
    </>
  );
}

function patchText(patch: NonNullable<OpenDecision["patch"]>): string {
  return `The patch removes ${count(patch.removed, "line")} and adds ${patch.added}. ${checksText(patch.checksOk)}`;
}

/** Where the first decision is, for the "Start reviewing" links. */
function firstReviewHref(decisions: OpenDecision[]): string | null {
  const first = decisions.find(({ findingKeys }) => findingKeys.length > 0);
  return first ? findingHref(first.repo, first.findingKeys[0] as string) : null;
}

function DecisionItem({ decision }: Readonly<{ decision: OpenDecision }>) {
  const first = decision.findingKeys[0];
  const reasons = [...new Set(decision.reasons.map(plain).filter((reason) => reason !== ""))];
  return (
    <Row
      place={<Place {...decision} />}
      marks={<ConfidenceMark confidence={decision.confidence} compact />}
      action={
        first && (
          <ActionLink href={findingHref(decision.repo, first)}>
            Review <span className="sr-only">{decision.symbols.join(", ")}</span>
          </ActionLink>
        )
      }
    >
      {decision.patch && <p className="text-xs text-muted">{patchText(decision.patch)}</p>}
      {reasons.length > 0 && (
        <Fold summary={`Why it was flagged (${count(reasons.length, "reason")})`} className="-my-1">
          <ul className="mb-2 list-disc space-y-1 pl-5 text-muted [overflow-wrap:anywhere]">
            {reasons.map((reason) => (
              <li key={reason}>{sentence(reason)}</li>
            ))}
          </ul>
        </Fold>
      )}
    </Row>
  );
}

/** Decisions under the name of their repository, so that a long night reads as a few short lists. */
const ALL = "";

function Decisions({ decisions }: Readonly<{ decisions: OpenDecision[] }>) {
  const [chosen, setChosen] = useState(ALL);
  if (decisions.length === 0) return <p className="text-xs text-muted">Nothing waits for your decision.</p>;
  const repos = [...new Set(decisions.map(({ repo }) => repo))];
  if (repos.length === 1) {
    return <List items={decisions} none="">{(decision) => <DecisionItem key={decision.unitKey} decision={decision} />}</List>;
  }
  const options = [
    { value: ALL, label: `All ${decisions.length}` },
    ...repos.map((repo) => ({ value: repo, label: `${shortRepo(repo)} ${decisions.filter((decision) => decision.repo === repo).length}` })),
  ];
  return (
    <div className="space-y-6">
      <Segmented label="Repository" value={chosen} onChange={setChosen} options={options} />
      {repos.filter((repo) => chosen === ALL || repo === chosen).map((repo) => {
        const mine = decisions.filter((decision) => decision.repo === repo);
        return (
          <div key={repo}>
            <h3 className="mb-1 flex items-baseline gap-2" title={repo}>
              {shortRepo(repo)} <span className="text-xs text-muted font-normal">{mine.length}</span>
            </h3>
            <List items={mine} none="">
              {(decision) => <DecisionItem key={decision.unitKey} decision={decision} />}
            </List>
          </div>
        );
      })}
    </div>
  );
}

const GATE_TONES: Record<ReportedPr["gate"], Tone> = { passed: "success", failed: "critical", pending: "neutral", "not-analysed": "warning" };

function PrItem({ pr }: Readonly<{ pr: ReportedPr }>) {
  return (
    <Row
      place={<Place symbols={pr.symbols} path={pr.path} repo={pr.repo} />}
      marks={
        <Badge tone={isReady(pr) ? "success" : GATE_TONES[pr.gate]}>
          {prState(pr)}
        </Badge>
      }
      action={<PrLink number={pr.number} url={pr.url} />}
    />
  );
}

function NightFacts({ night }: Readonly<{ night: Night }>) {
  const { startedAt, endsAt, endedAt, until, interruptions, use, failedLooks } = night;
  const end = endedAt === null ? `Still under way. The figures go up to ${clockOf(until)}.` : `Ended at ${momentOf(endedAt)}.`;
  const rows: [string, ReactNode][] = [
    ["Shift", `Started at ${momentOf(startedAt)}, for ${duration(Date.parse(endsAt) - Date.parse(startedAt))}. ${end}`],
    ["Running", duration(night.runningMs)],
    ["Busy", `${duration(night.busyMs)} inside steps`],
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
    ["Patch runs", `${use.tirion.used} of ${use.tirion.cap}`],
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
    failures.length > 0 && { tone: "critical", text: `Read why ${count(failures.length, "change")} ${failures.length === 1 ? "was" : "were"} stopped, under Stopped for safety.` },
    decisions.length > 0 && {
      tone: "warning",
      text: (() => {
        const href = firstReviewHref(decisions);
        const words = `Review ${count(decisions.length, "change")} waiting for your decision.`;
        return href ? <Link href={href}>{words}</Link> : words;
      })(),
    },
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
    <section aria-labelledby="next-steps">
      <h2 id="next-steps">Next steps</h2>
      {steps.length === 0 ? (
        <p className="mt-3 text-sm">Nothing needs you. The crew goes on at the next shift.</p>
      ) : (
        <ol className="mt-3 divide-y divide-line">
          {steps.map((step) => (
            <li key={step.place} className="flex gap-3 py-2.5 first:pt-0">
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

/** The night in one or two plain sentences. */
function storyText(report: Report): string {
  const { counts, repos } = report;
  if (counts.found === 0) return foundText(report);
  const checked = `The crew checked ${count(repos.length, "repository").replace(/ys$/, "ies")} and flagged ${counts.found} pieces of code that looked unused.`;
  const verb = (n: number) => (n === 1 ? "is" : "are");
  return `${checked} A closer look showed ${counts.kept} ${verb(counts.kept)} in use, and ${counts.dead} may really be unused.`;
}

function Summary({ report }: Readonly<{ report: Report }>) {
  const { fake, repos, night } = report;
  const ended = night.endedAt !== null;
  const names = repos.map(({ repo }) => shortRepo(repo)).join(", ");
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-10 gap-y-5">
      <div className="flex min-w-0 flex-[1_1_480px] flex-col gap-2">
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <Badge tone={ended ? "neutral" : "info"}>{ended ? "Shift finished" : "Still under way"}</Badge>
          {night.interruptions.length > 0 && <Badge tone="critical">{count(night.interruptions.length, "interruption")}</Badge>}
          <span>Night of {momentOf(night.startedAt)}</span>
        </p>
        <h1 className="text-title font-extrabold tracking-[-0.025em]">
          {fake && "FAKE: "}
          {headlineText(report)}
        </h1>
        <p className="text-muted">
          {storyText(report)}
          {names && ` (${names})`}
        </p>
      </div>
      <div className="w-full flex-[0_1_420px]">
        <Listen report={report} />
      </div>
    </header>
  );
}

/** From what the crew flagged to what is left for a person, left to right: the same five stages as the Command Centre. */
function Pipeline({ report }: Readonly<{ report: Report }>) {
  const { counts, decisions, night } = report;
  const href = firstReviewHref(decisions);
  const stages: Stage[] = [
    { label: "Flagged", value: counts.found, tone: "info" },
    { label: "In use", value: counts.kept, tone: "success" },
    { label: "May be unused", value: counts.dead, tone: "warning" },
    {
      label: "Needs you",
      value: decisions.length,
      tone: "warning",
      urgent: decisions.length > 0,
      action: href && (
        <Link href={href} className="btn w-full border-on-brand bg-on-brand text-brand hover:bg-ink hover:text-brand">
          Start reviewing
          <Icon name="arrow" />
        </Link>
      ),
    },
    { label: "PRs ready", value: counts.readyPrs, tone: "success" },
  ];
  const { tested, passed, failed } = night.patches;
  const dropped = failed === 1 ? "was" : "were";
  const worse = failed > 0 ? `, ${failed} made them worse and ${dropped} dropped.` : ".";
  const note =
    tested > 0 ? (
      <span>
        <strong className="text-ink">Safety check:</strong> {passed} of {count(tested, "tested patch").replace(/patchs$/, "patches")} kept the
        project&rsquo;s checks as good as before{worse}
      </span>
    ) : undefined;
  return <Stages label="What happened overnight" stages={stages} note={note} />;
}

/** What the night spent of its budgets, and how much of its time was work. */
function Budget({ report }: Readonly<{ report: Report }>) {
  const { use } = report.night;
  return (
    <Section title="Budget">
      <div className="card space-y-4 p-4">
        <Meter label="AI model calls" used={use.model.used} cap={use.model.cap} unit="calls" />
        <Meter label="Patch runs" used={use.tirion.used} cap={use.tirion.cap} unit="runs" />
      </div>
    </Section>
  );
}

type CriticalItem = { failure: Report["failures"][number] } | { pr: ReportedPr };

/** A short name for why a change was stopped. The reason under it says the rest. */
const STOPPED_WORDS: Record<Report["failures"][number]["problem"], { label: string; tone: Tone }> = {
  "validation-failed": { label: "Checks got worse", tone: "critical" },
  "audit-refused": { label: "The Auditor said no", tone: "critical" },
  "patch-refused": { label: "Patch not accepted", tone: "critical" },
  blocked: { label: "Blocked", tone: "warning" },
  error: { label: "Something went wrong", tone: "critical" },
  "report-only": { label: "Report only", tone: "neutral" },
};

function CriticalRow({ item }: Readonly<{ item: CriticalItem }>) {
  if ("failure" in item) {
    const { failure } = item;
    const { label, tone } = STOPPED_WORDS[failure.problem];
    return (
      <Row
        place={<Place {...failure} />}
        action={
          <Badge tone={tone}>
            {label}
          </Badge>
        }
      >
        <p className="text-muted [overflow-wrap:anywhere]">{sentence(plain(failure.reason))}</p>
      </Row>
    );
  }
  return (
    <Row
      place={<Place symbols={item.pr.symbols} path={item.pr.path} repo={item.pr.repo} />}
      action={
        <Badge tone="critical">
          SonarQube failed
        </Badge>
      }
    >
      <p className="text-muted">
        SonarQube failed on <PrLink number={item.pr.number} url={item.pr.url} />. Look there before merging.
      </p>
    </Row>
  );
}

const criticalKey = (item: CriticalItem): string =>
  "failure" in item ? `${item.failure.repo}-${item.failure.path}-${item.failure.symbols.join()}-${item.failure.problem}` : item.pr.url;

function Body({ report }: Readonly<{ report: Report }>) {
  const { fake, shiftId, decisions, pullRequests, night, kept, failures, waiting } = report;
  const gateFailed = pullRequests.filter(({ gate, state }) => gate === "failed" && state === "open");
  const critical: CriticalItem[] = [...failures.map((failure) => ({ failure })), ...gateFailed.map((pr) => ({ pr }))];
  const patchless = decisions.length > 0 && decisions.every(({ patch }) => !patch);
  return (
    <>
      <Summary report={report} />
      <Pipeline report={report} />
      <div className="grid gap-x-6 gap-y-8 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr]">
        <div className="space-y-10 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          {critical.length > 0 && (
            <Section id="stopped" title="Stopped for safety" count={critical.length} note="nothing was removed">
              <List items={critical} none="">
                {(item) => <CriticalRow key={criticalKey(item)} item={item} />}
              </List>
            </Section>
          )}
          {decisions.length > 0 && (
            <Section id="decisions" title="Needs your decision" count={decisions.length} note={patchless ? "the crew writes each patch after you approve" : undefined}>
              <Decisions decisions={decisions} />
            </Section>
          )}
          {pullRequests.length > 0 && (
            <Section id="prs" title="Pull requests" count={pullRequests.length}>
              <List items={pullRequests} none="">
                {(pr) => <PrItem key={pr.url} pr={pr} />}
              </List>
            </Section>
          )}
          {waiting.units.length > 0 && (
            <Section id="waiting" title="Waiting" count={waiting.units.length}>
              <List items={waiting.units} none="">
                {(unit) => (
                  <Row key={unit.unitKey} place={<Place {...unit} />}>
                    <p className="text-muted">{unit.reason}</p>
                  </Row>
                )}
              </List>
            </Section>
          )}
          {kept.length > 0 && (
            <Fold summary={`In use, left alone (${kept.length})`}>
              <List items={kept} none="">
                {(item) => (
                  <Row key={item.key} place={<Place symbols={[item.symbol]} path={item.path} repo={item.repo} />}>
                    <p className="text-muted [overflow-wrap:anywhere]">{sentence(item.reasons.map(plain).join("; ")) || "No reason was stored."}</p>
                  </Row>
                )}
              </List>
            </Fold>
          )}
        </div>
        <div className="order-first lg:order-none lg:col-start-2 lg:row-start-1">
          <NextSteps report={report} />
        </div>
        <div className="space-y-8 self-start lg:sticky lg:top-6 lg:col-start-2 lg:row-start-2">
          <Budget report={report} />
          <Fold summary="How the night went">
            <NightFacts night={night} />
            <p className="mt-3 text-sm text-muted [overflow-wrap:anywhere]">
              Every step is in <Code>{`${fake ? "runs-fakes" : "runs"}/${shiftId}/log.txt`}</Code>, written at {momentOf(report.generatedAt)}.
            </p>
          </Fold>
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
