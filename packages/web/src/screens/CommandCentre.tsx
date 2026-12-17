import { type FindingSummary, MAX_REQUESTED_HOURS, type RepoStatus, type Status, count, isReady } from "@dcd/contracts/browser";
import { type SubmitEvent, useState } from "react";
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
  Dot,
  Link,
  Loaded,
  Metric,
  Section,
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

function shiftBadge({ crew, shift }: Status): { words: string; tone: Tone } {
  if (crew === "down") return { words: shift ? "Shift interrupted" : "Crew down", tone: "critical" };
  if (shift) return { words: `On shift until ${clockOf(shift.endsAt)}`, tone: "success" };
  return { words: "Idle", tone: "neutral" };
}

function NowLine({ status }: Readonly<{ status: Status }>) {
  const { step } = status;
  if (!step) return null;
  return (
    <div className="card mt-5 flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
      <Dot tone="info" pulse />
      <Badge tone="info">{AGENT_NAMES[step.agent]}</Badge>
      <p className="min-w-0 flex-1 text-muted">
        Now {AGENT_NAMES[step.agent]}: {step.message}
        {step.repo && (
          <>
            {" "}
            in <Code>{step.repo}</Code>
          </>
        )}
        .
      </p>
    </div>
  );
}

function Said({ outcome }: Readonly<{ outcome: Outcome | undefined }>) {
  const look = outcome?.ok === false ? "text-critical-ink" : "text-success-ink";
  return (
    <p aria-live="polite" className={`mt-2 text-sm font-medium ${look}`}>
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
    <fieldset className="min-w-0 flex-1">
      <legend className="label mb-2 text-muted">Repositories</legend>
      <div className="flex flex-wrap gap-2">
        {repos.map(({ repo, branch }) => (
          <label
            key={repo}
            className="flex h-10 cursor-pointer items-center gap-2 rounded-md border border-line-strong bg-sheet px-3 text-sm transition hover:border-accent has-checked:border-accent has-checked:bg-tint"
          >
            <input type="checkbox" checked={chosen.includes(repo)} onChange={(event) => toggle(repo, event.target.checked)} />
            <span className="font-mono">{repo}</span>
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
  if (repos.length === 0) return <p className="text-sm text-muted">No repositories are configured. List them in repos.json, then start a shift.</p>;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void run(() => api.start({ repos: chosen, hours: Number(hours) }), reload);
  };
  return (
    <form onSubmit={submit}>
      <div className="flex flex-wrap items-end gap-4">
        <RepoChoice repos={repos} chosen={chosen} onChange={setChosen} />
        <label className="flex flex-col">
          <span className="label mb-2 text-muted">Hours</span>
          <input
            type="number"
            min="0.5"
            max={MAX_REQUESTED_HOURS}
            step="0.5"
            required
            value={hours}
            onChange={(event) => setHours(event.target.value)}
            className="h-10 w-24 rounded-md border border-line-strong bg-sheet px-3 text-sm transition hover:border-ink focus:border-accent"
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
    <Section title="Start a shift" className="mt-6">
      <Loaded resource={repos} what="the repositories">
        {({ items }) => <StartForm repos={items} waiting={status.waitingCommands.includes("start")} />}
      </Loaded>
    </Section>
  );
}

function Metrics({ status }: Readonly<{ status: Status }>) {
  const { counts, use } = status;
  return (
    <ul aria-label="Counts" className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
      <li>
        <Metric value={counts.findings} label="Findings" hint={`${counts.kept} kept as in use`} />
      </li>
      <li>
        <Metric value={counts.investigated} label="Investigated" hint={`Model calls ${use.model.used} of ${use.model.cap}`} tone="info" />
      </li>
      <li>
        <Metric value={counts.dead} label="Potentially dead" hint={`Tirion runs ${use.tirion.used} of ${use.tirion.cap}`} />
      </li>
      <li>
        <Metric value={counts.readyPrs} label="PRs ready" hint={`${counts.openPrs} open`} tone={counts.readyPrs > 0 ? "success" : "neutral"} />
      </li>
      <li>
        <Metric value={counts.needDecision} label="Awaiting review" hint="Need your decision" tone={counts.needDecision > 0 ? "critical" : "neutral"} />
      </li>
    </ul>
  );
}

function FindingCell({ finding }: Readonly<{ finding: FindingSummary }>) {
  return (
    <span className="min-w-0">
      <span className="block truncate font-mono text-sm font-semibold">{finding.symbol}</span>
      <span className="block truncate text-xs text-muted" title={`${finding.path} in ${finding.repo}`}>
        {finding.path} · {finding.repo}
      </span>
    </span>
  );
}

const ROW = "grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 rounded-md px-2 py-2.5 transition hover:bg-paper";

function DecisionRow({ finding }: Readonly<{ finding: FindingSummary }>) {
  return (
    <li className={ROW}>
      <FindingCell finding={finding} />
      <ConfidenceMark confidence={finding.confidence} compact />
      <ActionLink href={findingHref(finding.repo, finding.key)}>
        Review <span className="sr-only">{finding.symbol}</span>
      </ActionLink>
    </li>
  );
}

function Decisions({ needed }: Readonly<{ needed: number }>) {
  const page = useResource(() => api.findings({ needsDecision: "true", limit: SHOWN_DECISIONS }), `decisions-${needed}`);
  return (
    <Section title="Pending decisions" count={needed} tone="critical">
      <Loaded resource={page} what="the findings that wait for you">
        {({ items, total }) =>
          items.length === 0 ? (
            <p className="text-sm text-muted">Nothing waits for you.</p>
          ) : (
            <>
              <ul className="-mx-2 divide-y divide-line">
                {items.map((finding) => (
                  <DecisionRow key={finding.key} finding={finding} />
                ))}
              </ul>
              {total > items.length && <p className="mt-3 text-xs text-muted">And {total - items.length} more.</p>}
            </>
          )
        }
      </Loaded>
    </Section>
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
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 rounded-md px-2 py-2.5 transition hover:bg-paper sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
      <FindingCell finding={finding} />
      <span className="hidden sm:inline">
        <Badge tone={verdict.tone}>{verdict.words}</Badge>
      </span>
      <span className="hidden sm:inline">{pr ? <Badge tone={isReady(pr) ? "success" : "info"}>#{pr.number}</Badge> : null}</span>
      <Link href={findingHref(finding.repo, finding.key)} className="text-sm font-semibold">
        Details <span className="sr-only">{finding.symbol}</span>
      </Link>
    </li>
  );
}

function Results({ lastEvent }: Readonly<{ lastEvent: number }>) {
  const page = useResource(() => api.findings({ limit: SHOWN_RESULTS }), `results-${lastEvent}`);
  return (
    <Section title="Investigation results">
      <Loaded resource={page} what="the findings">
        {({ items, total }) =>
          items.length === 0 ? (
            <p className="text-sm text-muted">No findings yet. They appear once a repository is surveyed.</p>
          ) : (
            <>
              <ul className="-mx-2 divide-y divide-line">
                {items.map((finding) => (
                  <ResultRow key={`${finding.repo}-${finding.key}`} finding={finding} />
                ))}
              </ul>
              {total > items.length && <p className="mt-3 text-xs text-muted">Showing {items.length} of {total}.</p>}
            </>
          )
        }
      </Loaded>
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
            <p className="text-sm text-muted">Nothing has happened yet.</p>
          ) : (
            <ol className="relative space-y-3 border-l border-line pl-4">
              {items.toReversed().map(({ seq, event }) => (
                <li key={seq} className="relative text-sm">
                  <span className="absolute top-1.5 -left-[1.3rem]">
                    <Dot tone={event.agent === "system" ? "neutral" : "info"} />
                  </span>
                  <span className="flex items-center gap-2 text-xs text-muted">
                    <Time iso={event.ts} withSeconds />
                    <span className="label">{AGENT_NAMES[event.agent]}</span>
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
            <ul className="divide-y divide-line">
              {items.map((repo) => (
                <li key={repo.repo} className="py-2.5 text-sm first:pt-0">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono font-semibold">{repo.repo}</span>
                    <Badge tone={repo.survey ? "success" : "neutral"}>{repo.survey ? "Surveyed" : "Not surveyed"}</Badge>
                  </span>
                  <span className="mt-1 block text-xs text-muted">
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
      {(data) => {
        const badge = shiftBadge(data);
        return (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="label text-muted">Command Centre</p>
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <h1 aria-live="polite">{headline(data)}</h1>
                  <Badge tone={badge.tone} dot>
                    {badge.words}
                  </Badge>
                </div>
              </div>
              {data.shift && <StopShift status={data} />}
            </div>
            <NowLine status={data} />
            {!data.shift && <StartPanel status={data} />}
            <Metrics status={data} />
            <div className="mt-6 grid gap-6 lg:grid-cols-3">
              <div className="space-y-6 lg:col-span-2">
                <Decisions needed={data.counts.needDecision} />
                <Results lastEvent={data.lastEvent} />
              </div>
              <div className="space-y-6">
                <RecentActivity lastEvent={data.lastEvent} />
                <Repositories />
              </div>
            </div>
          </>
        );
      }}
    </Loaded>
  );
}
