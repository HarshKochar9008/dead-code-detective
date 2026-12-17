import { type FindingSummary, MAX_REQUESTED_HOURS, type RepoStatus, type Status, count } from "@dcd/contracts/browser";
import { type SubmitEvent, useState } from "react";
import { type Outcome, useAction } from "../action.ts";
import { api } from "../api.ts";
import { useResource } from "../live.tsx";
import { findingHref } from "../route.ts";
import { useStatus } from "../status.ts";
import { AGENT_NAMES, Button, Code, ConfidenceMark, Facts, Link, Loaded, Section, Time, clockOf } from "../ui.tsx";

const RECENT = 15;

function headline({ crew, shift, step }: Status): string {
  if (crew === "never-started") return "The crew has not started yet.";
  if (crew === "down") return "The crew is down.";
  if (!shift) return "No shift is running.";
  return step ? "The crew is working." : "The crew is between steps.";
}

function NowLine({ status }: Readonly<{ status: Status }>) {
  const { step, shift } = status;
  return (
    <p className="mt-3 text-muted">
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
    <p aria-live="polite" className={`mt-2 ${outcome?.ok === false ? "text-accent" : ""}`}>
      {outcome && (outcome.ok ? outcome.text : `Not done: ${outcome.text}`)}
    </p>
  );
}

function StopShift({ status }: Readonly<{ status: Status }>) {
  const { busy, outcome, run } = useAction();
  const { reload } = useStatus();
  const asked = status.waitingCommands.includes("stop");
  return (
    <div>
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
    <fieldset>
      <legend className="font-semibold">Repositories</legend>
      {repos.map(({ repo, branch }) => (
        <label key={repo} className="mt-1 flex items-center gap-2">
          <input type="checkbox" checked={chosen.includes(repo)} onChange={(event) => toggle(repo, event.target.checked)} />
          <Code>{repo}</Code>
          {branch && <span className="text-muted">on {branch}</span>}
        </label>
      ))}
    </fieldset>
  );
}

function StartForm({ repos, waiting }: Readonly<{ repos: RepoStatus[]; waiting: boolean }>) {
  const [chosen, setChosen] = useState(() => repos.map(({ repo }) => repo));
  const [hours, setHours] = useState("7");
  const { busy, outcome, run } = useAction();
  const { reload } = useStatus();
  if (repos.length === 0) return <p>No repositories are configured. List them in repos.json, then start a shift.</p>;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void run(() => api.start({ repos: chosen, hours: Number(hours) }), reload);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-8">
      <RepoChoice repos={repos} chosen={chosen} onChange={setChosen} />
      <label className="flex flex-col">
        <span className="font-semibold">Hours</span>
        <input
          type="number"
          min="0.5"
          max={MAX_REQUESTED_HOURS}
          step="0.5"
          required
          value={hours}
          onChange={(event) => setHours(event.target.value)}
          className="w-24 rounded-sm border border-ink bg-sheet px-2 py-1"
        />
      </label>
      <div>
        <Button type="submit" primary disabled={busy || waiting || chosen.length === 0}>
          {waiting ? "Start asked for" : "Start a shift"}
        </Button>
        <Said outcome={outcome} />
      </div>
    </form>
  );
}

function ShiftControl({ status }: Readonly<{ status: Status }>) {
  const repos = useResource(api.repos, "repos");
  if (status.shift) return <StopShift status={status} />;
  return (
    <Section title="Start a shift">
      <Loaded resource={repos} what="the repositories">
        {({ items }) => <StartForm repos={items} waiting={status.waitingCommands.includes("start")} />}
      </Loaded>
    </Section>
  );
}

function Counts({ status }: Readonly<{ status: Status }>) {
  const { counts, use } = status;
  const cells: [number, string, boolean][] = [
    [counts.findings, "findings", false],
    [counts.investigated, "investigated so far", false],
    [counts.dead, "that may be dead", false],
    [counts.readyPrs, "pull requests ready for review", false],
    [counts.needDecision, "waiting for you", counts.needDecision > 0],
  ];
  return (
    <>
      <ul className="mt-10 grid grid-cols-2 border-t border-ink md:grid-cols-5" aria-label="Counts">
        {cells.map(([value, label, isUrgent]) => (
          <li key={label} className="border-b border-line py-5 pr-4">
            <span className={`block text-4xl ${isUrgent ? "text-accent" : ""}`}>{value}</span>
            {label}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-muted">
        {counts.kept} kept as in use. {counts.openPrs} open pull requests. Model calls in the newest shift: {use.model.used} of{" "}
        {use.model.cap}. Tirion runs: {use.tirion.used} of {use.tirion.cap}.
      </p>
    </>
  );
}

function DecisionRow({ finding }: Readonly<{ finding: FindingSummary }>) {
  return (
    <li className="grid gap-2 border-b border-line py-3 md:grid-cols-[2fr_1fr_auto]">
      <span>
        <Code>{finding.symbol}</Code>
        <span className="block font-mono text-sm text-muted">
          {finding.path} in {finding.repo}
        </span>
      </span>
      <ConfidenceMark confidence={finding.confidence} />
      <Link href={findingHref(finding.repo, finding.key)} className="text-accent">
        Review <span className="sr-only">{finding.symbol}</span>
      </Link>
    </li>
  );
}

function Decisions({ needed }: Readonly<{ needed: number }>) {
  const page = useResource(() => api.findings({ needsDecision: "true", limit: 50 }), `decisions-${needed}`);
  return (
    <Section title={`Waiting for your decision: ${needed}`}>
      <Loaded resource={page} what="the findings that wait for you">
        {({ items, total }) =>
          items.length === 0 ? (
            <p>Nothing waits for you.</p>
          ) : (
            <>
              <ul>
                {items.map((finding) => (
                  <DecisionRow key={finding.key} finding={finding} />
                ))}
              </ul>
              {total > items.length && <p className="mt-2 text-muted">And {total - items.length} more.</p>}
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
            <p>Nothing has happened yet.</p>
          ) : (
            <ol>
              {items.toReversed().map(({ seq, event }) => (
                <li key={seq} className="grid gap-x-6 border-b border-line py-2 md:grid-cols-[6rem_9rem_1fr_auto]">
                  <Time iso={event.ts} withSeconds />
                  <span className={event.agent === "system" ? "text-accent" : "font-semibold"}>{AGENT_NAMES[event.agent]}</span>
                  <span>{event.message}</span>
                  <span className="font-mono text-sm text-muted">{event.ref ?? event.repo ?? ""}</span>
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
            items.map((repo) => (
              <div key={repo.repo} className="mb-6">
                <h3 className="font-mono">{repo.repo}</h3>
                <Facts
                  rows={[
                    ["Branch", branchText(repo)],
                    ["Survey", surveyText(repo)],
                    ["SonarQube", repo.sonarProject ?? "Not configured"],
                    ["Open pull requests", String(repo.openPrs)],
                  ]}
                />
              </div>
            ))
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
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div>
              <h1 aria-live="polite">{headline(data)}</h1>
              <NowLine status={data} />
            </div>
            {data.shift && <ShiftControl status={data} />}
          </div>
          {!data.shift && <ShiftControl status={data} />}
          <Counts status={data} />
          <div className="grid gap-x-12 md:grid-cols-[2fr_1fr]">
            <div>
              <Decisions needed={data.counts.needDecision} />
              <RecentActivity lastEvent={data.lastEvent} />
            </div>
            <Repositories />
          </div>
        </>
      )}
    </Loaded>
  );
}
