import { type FindingSummary, MAX_REQUESTED_HOURS, type RepoStatus, type Status, count, isReady } from "@dcd/contracts/browser";
import { type ReactNode, type SubmitEvent, useState } from "react";
import { type Outcome, useAction } from "../action.ts";
import { api } from "../api.ts";
import { useResource } from "../live.tsx";
import { findingHref } from "../route.ts";
import { useStatus } from "../status.ts";
import {
  AGENT_NAMES,
  ActionLink,
  Badge,
  Button,
  Code,
  ConfidenceMark,
  FileTile,
  Loaded,
  Metric,
  PartsBar,
  Honeycomb,
  percent,
  Section,
  Segmented,
  Time,
  type Tone,
  clockOf,
} from "../ui.tsx";

/** Enough to see what the crew is doing; the rest is in the log. */
const RECENT = 8;
/** The newest few; the count says how many more there are. */
const SHOWN_DECISIONS = 5;
const SHOWN_RESULTS = 6;

function headline({ crew, shift, step }: Status): string {
  if (crew === "never-started") return "The crew has not started yet.";
  if (crew === "down") return "The crew is down.";
  if (!shift) return "No shift is running.";
  return step ? "The crew is working." : "The crew is between steps.";
}

function NowLine({ status }: Readonly<{ status: Status }>) {
  const { step, shift } = status;
  if (!step && !shift) return <p className="caption mt-2">Choose the repositories and the hours, and the crew works through the night.</p>;
  return (
    <p className="caption mt-2">
      {step && (
        <>
          Now {AGENT_NAMES[step.agent]}: {step.message}
          {step.repo && (
            <>
              {" "}
              in <Code>{step.repo}</Code>
            </>
          )}
          .{" "}
        </>
      )}
      {shift && <>The shift ends at {clockOf(shift.endsAt)}.</>}
    </p>
  );
}

function Said({ outcome }: Readonly<{ outcome: Outcome | undefined }>) {
  return (
    <p aria-live="polite" className={`mt-2 text-sm ${outcome?.ok === false ? "text-critical-ink" : "text-success-ink"}`}>
      {outcome && (outcome.ok ? outcome.text : `Not done: ${outcome.text}`)}
    </p>
  );
}

function StopShift({ status }: Readonly<{ status: Status }>) {
  const { busy, outcome, run } = useAction();
  const { reload } = useStatus();
  const asked = status.waitingCommands.includes("stop");
  return (
    <div className="text-right">
      <Button onClick={() => void run(api.stop, reload)} disabled={busy || asked}>
        {asked ? "Stop asked for" : "Stop after this step"}
      </Button>
      <Said outcome={outcome} />
    </div>
  );
}

function RepoChoice({ repos, chosen, onChange }: Readonly<{ repos: RepoStatus[]; chosen: string[]; onChange: (repos: string[]) => void }>) {
  const toggle = (repo: string, on: boolean) => onChange(on ? [...chosen, repo] : chosen.filter((each) => each !== repo));
  return (
    <fieldset className="w-full min-w-0 sm:w-auto sm:flex-1">
      <legend className="caption mb-2">Repositories</legend>
      <div className="flex flex-wrap gap-2">
        {repos.map(({ repo, branch }) => (
          <label
            key={repo}
            className="flex h-10 max-w-full cursor-pointer items-center gap-2 rounded-full border border-line-strong px-4 text-sm whitespace-nowrap transition hover:border-ink has-checked:border-ink"
          >
            <input type="checkbox" checked={chosen.includes(repo)} onChange={(event) => toggle(repo, event.target.checked)} />
            <span className="truncate">{repo}</span>
            {branch && <span className="text-muted">on {branch}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function StartForm({ repos, waiting }: Readonly<{ repos: RepoStatus[]; waiting: boolean }>) {
  const [chosen, setChosen] = useState(() => repos.map(({ repo }) => repo));
  const [hours, setHours] = useState("7");
  const { busy, outcome, run } = useAction();
  const { reload } = useStatus();
  if (repos.length === 0) return <p className="caption">No repositories are configured. List them in repos.json, then start a shift.</p>;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void run(() => api.start({ repos: chosen, hours: Number(hours) }), reload);
  };
  return (
    <form onSubmit={submit}>
      <div className="flex flex-wrap items-end gap-4">
        <RepoChoice repos={repos} chosen={chosen} onChange={setChosen} />
        <label className="flex flex-col">
          <span className="caption mb-2">Hours</span>
          <input
            type="number"
            min="0.5"
            max={MAX_REQUESTED_HOURS}
            step="0.5"
            required
            value={hours}
            onChange={(event) => setHours(event.target.value)}
            className="h-10 w-24 rounded-full border border-line-strong px-4 text-sm transition hover:border-ink focus:border-ink"
          />
        </label>
        <Button type="submit" primary disabled={busy || waiting || chosen.length === 0}>
          {waiting ? "Start asked for" : "Start a shift"}
        </Button>
      </div>
      <Said outcome={outcome} />
    </form>
  );
}

function StartPanel({ status }: Readonly<{ status: Status }>) {
  const repos = useResource(api.repos, "repos");
  return (
    <section aria-label="Start a shift" className="mt-8 rounded-lg bg-soft p-5">
      <Loaded resource={repos} what="the repositories">
        {({ items }) => <StartForm repos={items} waiting={status.waitingCommands.includes("start")} />}
      </Loaded>
    </section>
  );
}

/** The figure that asks for a person, and how far the investigation has got. */
function Overview({ status }: Readonly<{ status: Status }>) {
  const { counts } = status;
  const open = Math.max(0, counts.findings - counts.dead - counts.kept);
  return (
    <div className="mt-10 grid gap-x-16 gap-y-8 border-b border-line pb-10 lg:grid-cols-[auto_1fr] lg:items-end">
      <div>
        <p className="display text-[4.5rem] leading-[0.9] sm:text-[5.5rem]">{counts.needDecision}</p>
        <p className="caption mt-3 text-base">{counts.needDecision === 1 ? "change waits" : "changes wait"} for your decision</p>
      </div>
      <div>
        <p className="mb-4 text-[0.9375rem]">
          <span className="display text-2xl text-success-ink">{percent(counts.investigated, counts.findings)}%</span>{" "}
          <span className="text-muted">of the findings investigated</span>
        </p>
        <PartsBar
          label="Findings by verdict"
          parts={[
            { value: counts.kept, label: "kept as in use", tone: "success" },
            { value: counts.dead, label: "may be dead", tone: "warning" },
            { value: open, label: "without a verdict", tone: "neutral" },
          ]}
        />
      </div>
    </div>
  );
}

function share(part: number, whole: number): number | null {
  return whole > 0 ? percent(part, whole) : null;
}

function AtAGlance({ status }: Readonly<{ status: Status }>) {
  const { counts, use } = status;
  return (
    <Section title="Crew at a glance">
      <Honeycomb
        label="Shares of the findings, the pull requests and the budgets"
        cells={[
          { label: "Investigated", value: share(counts.investigated, counts.findings) },
          { label: "With a verdict", value: share(counts.dead + counts.kept, counts.findings) },
          { label: "PRs ready", value: share(counts.readyPrs, counts.openPrs) },
          { label: "Tirion runs left", value: share(use.tirion.cap - use.tirion.used, use.tirion.cap) },
          { label: "Model calls left", value: share(use.model.cap - use.model.used, use.model.cap) },
          { label: "Kept in use", value: share(counts.kept, counts.findings) },
        ]}
      />
    </Section>
  );
}

function Figures({ status }: Readonly<{ status: Status }>) {
  const { counts, use } = status;
  return (
    <ul aria-label="Counts" className="grid grid-cols-2 gap-y-6 border-b border-line py-8 md:grid-cols-4 md:divide-x md:divide-line [&>li]:px-0 md:[&>li]:px-8 md:[&>li:first-child]:pl-0">
      <li>
        <Metric value={counts.findings} label="Findings" hint={`${counts.kept} kept`} />
      </li>
      <li>
        <Metric value={counts.investigated} label="Investigated" hint={`${use.model.used} of ${use.model.cap} model calls`} />
      </li>
      <li>
        <Metric value={counts.dead} label="Potentially dead" hint={`${use.tirion.used} of ${use.tirion.cap} Tirion runs`} tone="warning" />
      </li>
      <li>
        <Metric value={counts.readyPrs} label="PRs ready" hint={`${counts.openPrs} open`} tone={counts.readyPrs > 0 ? "success" : "neutral"} />
      </li>
    </ul>
  );
}

function Who({ finding }: Readonly<{ finding: FindingSummary }>) {
  return (
    <span className="flex min-w-0 items-center gap-4">
      <FileTile path={finding.path} />
      <span className="min-w-0">
        <span className="block truncate font-medium">{finding.symbol}</span>
        <span className="caption block truncate" title={`${finding.path} in ${finding.repo}`}>
          {finding.path} · {finding.repo}
        </span>
      </span>
    </span>
  );
}

const ROW = "grid items-center gap-x-6 gap-y-2 py-3";

function DecisionRow({ finding }: Readonly<{ finding: FindingSummary }>) {
  return (
    <li className={`${ROW} grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_auto]`}>
      <Who finding={finding} />
      <span className="hidden sm:inline">
        <ConfidenceMark confidence={finding.confidence} compact />
      </span>
      <ActionLink href={findingHref(finding.repo, finding.key)}>
        Review <span className="sr-only">{finding.symbol}</span>
      </ActionLink>
    </li>
  );
}

const VERDICTS: Record<FindingSummary["status"], { words: string; tone: Tone }> = {
  dead: { words: "May be dead", tone: "warning" },
  kept: { words: "Kept", tone: "success" },
  candidate: { words: "No verdict", tone: "neutral" },
};

function ResultRow({ finding }: Readonly<{ finding: FindingSummary }>) {
  const verdict = VERDICTS[finding.status];
  const pr = finding.unit?.pr;
  return (
    <li className={`${ROW} grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_4rem_auto]`}>
      <Who finding={finding} />
      <span className="hidden sm:inline">
        <Badge tone={verdict.tone} dot>
          {verdict.words}
        </Badge>
      </span>
      <span className={`hidden text-sm sm:inline ${pr && isReady(pr) ? "text-success-ink" : "text-muted"}`}>{pr ? `PR #${pr.number}` : "No PR"}</span>
      <ActionLink href={findingHref(finding.repo, finding.key)}>
        Details <span className="sr-only">{finding.symbol}</span>
      </ActionLink>
    </li>
  );
}

function Rows<Item>({ items, total, none, more, children }: Readonly<{ items: Item[]; total: number; none: string; more: (rest: number) => string; children: (item: Item) => ReactNode }>) {
  if (items.length === 0) return <p className="caption">{none}</p>;
  return (
    <>
      <ul>{items.map(children)}</ul>
      {total > items.length && <p className="caption mt-3">{more(total - items.length)}</p>}
    </>
  );
}

function Decisions({ needed }: Readonly<{ needed: number }>) {
  const page = useResource(() => api.findings({ needsDecision: "true", limit: SHOWN_DECISIONS }), `decisions-${needed}`);
  return (
    <Loaded resource={page} what="the findings that wait for you">
      {({ items, total }) => (
        <Rows items={items} total={total} none="Nothing waits for you." more={(rest) => `And ${rest} more.`}>
          {(finding) => <DecisionRow key={finding.key} finding={finding} />}
        </Rows>
      )}
    </Loaded>
  );
}

function Results({ lastEvent }: Readonly<{ lastEvent: number }>) {
  const page = useResource(() => api.findings({ limit: SHOWN_RESULTS }), `results-${lastEvent}`);
  return (
    <Loaded resource={page} what="the findings">
      {({ items, total }) => (
        <Rows items={items} total={total} none="No findings yet. They appear once a repository is surveyed." more={(rest) => `And ${rest} more.`}>
          {(finding) => <ResultRow key={`${finding.repo}-${finding.key}`} finding={finding} />}
        </Rows>
      )}
    </Loaded>
  );
}

type View = "decisions" | "results";

function Work({ status }: Readonly<{ status: Status }>) {
  const [view, setView] = useState<View>("decisions");
  const decisions = view === "decisions";
  return (
    <Section
      title={decisions ? "Pending decisions" : "Investigation results"}
      count={decisions ? status.counts.needDecision : status.counts.findings}
      note={decisions ? "review them before the next shift" : "newest first"}
      action={
        <Segmented
          label="Show"
          value={view}
          onChange={setView}
          options={[
            { value: "decisions", label: "Decisions" },
            { value: "results", label: "All findings" },
          ]}
        />
      }
    >
      {decisions ? <Decisions needed={status.counts.needDecision} /> : <Results lastEvent={status.lastEvent} />}
    </Section>
  );
}

function RecentActivity({ lastEvent }: Readonly<{ lastEvent: number }>) {
  const page = useResource(() => api.events(Math.max(0, lastEvent - RECENT), RECENT), `events-${lastEvent}`);
  return (
    <Section title="Recent activity">
      <Loaded resource={page} what="the activity">
        {({ items }) =>
          items.length === 0 ? (
            <p className="caption">Nothing has happened yet.</p>
          ) : (
            <ol className="space-y-4">
              {items.toReversed().map(({ seq, event }) => (
                <li key={seq} className="text-sm">
                  <span className="caption flex gap-2 text-xs">
                    <Time iso={event.ts} withSeconds />
                    <span>·</span>
                    <span>{AGENT_NAMES[event.agent]}</span>
                  </span>
                  <span className="mt-0.5 line-clamp-2" title={event.message}>
                    {event.message}
                  </span>
                </li>
              ))}
            </ol>
          )
        }
      </Loaded>
    </Section>
  );
}

function surveyText({ survey }: RepoStatus): string {
  if (!survey) return "Not surveyed yet";
  const found = count(survey.candidates, "candidate");
  return survey.reportOnly ? `${found}. A check already fails, so nothing is removed` : found;
}

function branchText({ branch, head }: RepoStatus): string {
  const name = branch ?? "the default branch";
  return head ? `${name} at ${head.commit.slice(0, 7)}` : name;
}

function Repositories() {
  const repos = useResource(api.repos, "repos");
  return (
    <Section title="Repositories">
      <Loaded resource={repos} what="the repositories">
        {({ items }) =>
          items.length === 0 ? (
            <p>No repositories are configured.</p>
          ) : (
            <ul className="space-y-4">
              {items.map((repo) => (
                <li key={repo.repo} className="text-sm">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{repo.repo}</span>
                    <Badge tone={repo.survey ? "success" : "neutral"} dot>
                      {repo.survey ? "Surveyed" : "Not surveyed"}
                    </Badge>
                  </span>
                  <span className="caption mt-1 block text-xs">
                    {branchText(repo)} · {surveyText(repo)} · {count(repo.openPrs, "open pull request")} · SonarQube{" "}
                    {repo.sonarProject ?? "not configured"}
                  </span>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </Section>
  );
}

export function CommandCentre() {
  const status = useStatus();
  return (
    <Loaded resource={status} what="the crew's status">
      {(data) => (
        <>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 aria-live="polite">{headline(data)}</h1>
              <NowLine status={data} />
            </div>
            {data.shift && <StopShift status={data} />}
          </div>
          {!data.shift && <StartPanel status={data} />}
          <Overview status={data} />
          <Figures status={data} />
          <div className="grid gap-x-12 gap-y-10 pt-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <Work status={data} />
            <div className="space-y-10 lg:border-l lg:border-line lg:pl-12">
              <AtAGlance status={data} />
              <RecentActivity lastEvent={data.lastEvent} />
              <Repositories />
            </div>
          </div>
        </>
      )}
    </Loaded>
  );
}
