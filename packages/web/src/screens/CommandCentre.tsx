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
const SHOWN_RESULTS = 12;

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

/** Where the browser keeps the last choice, so the next shift starts from it. */
const CHOSEN_KEY = "dcd:chosen-repos";
const QUICK_HOURS = ["1", "3", "7"] as const;

function savedChoice(repos: RepoStatus[]): string[] {
  const open = repos.filter(({ hold }) => hold === null).map(({ repo }) => repo);
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CHOSEN_KEY) ?? "null");
    const kept = Array.isArray(saved) ? open.filter((repo) => saved.includes(repo)) : [];
    if (kept.length > 0) return kept;
  } catch {
    // A choice that cannot be read is no choice.
  }
  return open.length === 1 ? open : [];
}

function remember(chosen: string[]): void {
  try {
    localStorage.setItem(CHOSEN_KEY, JSON.stringify(chosen));
  } catch {
    // Private windows may refuse; the choice then lasts only as long as the page.
  }
}

/** The part after the owner, for a list in which every repository has the same owner. */
const withoutOwner = (repo: string) => repo.slice(repo.indexOf("/") + 1);

function RepoFacts({ repo }: Readonly<{ repo: RepoStatus }>) {
  const facts: string[] = [];
  if (repo.branch && repo.branch !== "main") facts.push(`on ${repo.branch}`);
  if (repo.survey) facts.push(count(repo.survey.candidates, "finding"));
  if (repo.openPrs > 0) facts.push(count(repo.openPrs, "open PR"));
  return (
    <span className="flex shrink-0 items-center gap-3 text-xs text-muted">
      {facts.map((fact) => (
        <span key={fact} className="whitespace-nowrap">
          {fact}
        </span>
      ))}
      {repo.survey ? (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-success-ink">
          <span aria-hidden className="size-1.5 rounded-full bg-success" />
          Surveyed
        </span>
      ) : (
        <span className="whitespace-nowrap">New</span>
      )}
    </span>
  );
}

function RepoRow({ repo, oneOwner, checked, onToggle }: Readonly<{ repo: RepoStatus; oneOwner: boolean; checked: boolean; onToggle: (on: boolean) => void }>) {
  const held = repo.hold !== null;
  const name = oneOwner ? withoutOwner(repo.repo) : repo.repo;
  return (
    <li>
      <label
        title={held ? `On hold: ${repo.hold}` : repo.repo}
        className={`flex min-h-12 items-center gap-3 rounded-md px-3 py-2 transition ${
          held ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-sheet has-checked:bg-sheet"
        }`}
      >
        <input type="checkbox" className="size-4 shrink-0 accent-current" checked={checked} disabled={held} onChange={(event) => onToggle(event.target.checked)} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {oneOwner && <span className="sr-only">{repo.repo.slice(0, repo.repo.indexOf("/") + 1)}</span>}
            {name}
          </span>
          {held && <span className="block truncate text-xs text-warning-ink">On hold: {repo.hold}</span>}
        </span>
        {!held && <RepoFacts repo={repo} />}
      </label>
    </li>
  );
}

function RepoChoice({ repos, chosen, onChange }: Readonly<{ repos: RepoStatus[]; chosen: string[]; onChange: (repos: string[]) => void }>) {
  const [query, setQuery] = useState("");
  const oneOwner = new Set(repos.map(({ repo }) => repo.split("/")[0])).size === 1;
  const words = query.trim().toLowerCase();
  const shown = repos.filter(({ repo }) => repo.toLowerCase().includes(words));
  // Repositories that can be chosen first, then those on hold, each group by name.
  const ordered = shown.toSorted((a, b) => Number(a.hold !== null) - Number(b.hold !== null) || a.repo.localeCompare(b.repo));
  const open = repos.filter(({ hold }) => hold === null).length;
  const toggle = (repo: string, on: boolean) => onChange(on ? [...chosen, repo] : chosen.filter((each) => each !== repo));
  return (
    <fieldset className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <legend className="caption float-left">
          Repositories <span className="text-ink">{chosen.length}</span> of {open} chosen
        </legend>
        <div className="flex items-center gap-2">
          {repos.length > 6 && (
            <input
              type="search"
              aria-label="Find a repository"
              placeholder="Find a repository"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
              className="h-9 w-56 rounded-full border border-line-strong bg-sheet px-4 text-sm transition hover:border-ink focus:border-ink"
            />
          )}
          {chosen.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="h-9 rounded-full px-3 text-sm text-muted transition hover:text-ink">
              Clear
            </button>
          )}
        </div>
      </div>
      {chosen.length > 0 && (
        <ul aria-label="Chosen repositories" className="mt-3 flex flex-wrap gap-2">
          {chosen.map((repo) => (
            <li key={repo}>
              <button
                type="button"
                onClick={() => toggle(repo, false)}
                className="inline-flex h-8 items-center gap-2 rounded-full bg-ink px-3.5 text-sm text-on-ink transition hover:bg-accent-strong"
              >
                {oneOwner ? withoutOwner(repo) : repo}
                <span aria-hidden>×</span>
                <span className="sr-only">, remove</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {ordered.length === 0 ? (
        <p className="caption mt-4">No repository matches “{query}”.</p>
      ) : (
        <ul className="mt-3 grid max-h-[22rem] gap-x-4 overflow-y-auto rounded-md border border-line p-1 sm:grid-cols-2">
          {ordered.map((repo) => (
            <RepoRow key={repo.repo} repo={repo} oneOwner={oneOwner} checked={chosen.includes(repo.repo)} onToggle={(on) => toggle(repo.repo, on)} />
          ))}
        </ul>
      )}
    </fieldset>
  );
}

function budgetText(chosen: number, { model, tirion }: Status["use"]): string {
  const calls = `${model.cap - model.used} model calls and ${tirion.cap - tirion.used} Tirion runs`;
  if (chosen <= 1) return `The shift may use ${calls}.`;
  return `${chosen} repositories share ${calls}, about ${Math.floor((model.cap - model.used) / chosen)} calls each.`;
}

function StartForm({ repos, status }: Readonly<{ repos: RepoStatus[]; status: Status }>) {
  const [chosen, setChosenState] = useState(() => savedChoice(repos));
  const [hours, setHours] = useState("7");
  const { busy, outcome, run } = useAction();
  const { reload } = useStatus();
  const waiting = status.waitingCommands.includes("start");
  if (repos.length === 0) return <p className="caption">No repositories are configured. List them in repos.json, then start a shift.</p>;
  const setChosen = (next: string[]) => {
    setChosenState(next);
    remember(next);
  };
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void run(() => api.start({ repos: chosen, hours: Number(hours) }), reload);
  };
  return (
    <form onSubmit={submit}>
      <RepoChoice repos={repos} chosen={chosen} onChange={setChosen} />
      <div className="mt-5 flex flex-wrap items-end justify-between gap-4 border-t border-line pt-5">
        <div className="flex flex-wrap items-end gap-3">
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
              className="h-10 w-24 rounded-full border border-line-strong bg-sheet px-4 text-sm transition hover:border-ink focus:border-ink"
            />
          </label>
          <div role="group" aria-label="Quick hours" className="inline-flex h-10 items-center rounded-full border border-line p-1">
            {QUICK_HOURS.map((each) => (
              <button
                key={each}
                type="button"
                aria-pressed={hours === each}
                onClick={() => setHours(each)}
                className={`rounded-full px-3.5 py-1 text-sm transition ${hours === each ? "bg-ink text-on-ink" : "text-muted hover:text-ink"}`}
              >
                {each} h
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <p className="caption max-w-xs text-xs">{chosen.length === 0 ? "Choose at least one repository." : budgetText(chosen.length, status.use)}</p>
          <Button type="submit" primary disabled={busy || waiting || chosen.length === 0}>
            {waiting ? "Start asked for" : "Start a shift"}
          </Button>
        </div>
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
        {({ items }) => <StartForm repos={items} status={status} />}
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

function Rows<Item>({
  items,
  total,
  none,
  more,
  onMore,
  children,
}: Readonly<{ items: Item[]; total: number; none: string; more: (rest: number) => string; onMore?: () => void; children: (item: Item) => ReactNode }>) {
  if (items.length === 0) return <p className="caption">{none}</p>;
  const rest = total - items.length;
  return (
    <>
      <ul>{items.map(children)}</ul>
      {rest > 0 &&
        (onMore ? (
          <div className="mt-4">
            <Button onClick={onMore}>{more(rest)}</Button>
          </div>
        ) : (
          <p className="caption mt-3">{more(rest)}</p>
        ))}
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
  const [limit, setLimit] = useState(SHOWN_RESULTS);
  const page = useResource(() => api.findings({ limit }), `results-${lastEvent}-${limit}`);
  return (
    <Loaded resource={page} what="the findings">
      {({ items, total }) => (
        <Rows
          items={items}
          total={total}
          none="No findings yet. They appear once a repository is surveyed."
          more={(rest) => (rest > SHOWN_RESULTS ? `Show ${SHOWN_RESULTS} more of ${rest}` : `Show ${rest} more`)}
          onMore={() => setLimit(limit + SHOWN_RESULTS)}
        >
          {(finding) => <ResultRow key={`${finding.repo}-${finding.key}`} finding={finding} />}
        </Rows>
      )}
    </Loaded>
  );
}

type View = "decisions" | "results";

function Work({ status }: Readonly<{ status: Status }>) {
  // With nothing to decide, the findings are what there is to see.
  const [view, setView] = useState<View>(status.counts.needDecision > 0 ? "decisions" : "results");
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
                    {event.repo && (
                      <>
                        <span>·</span>
                        <span className="min-w-0 truncate" title={event.repo}>
                          {withoutOwner(event.repo)}
                        </span>
                      </>
                    )}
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

/** How many repositories the list shows before it offers the rest: three full rows of three. */
const SHOWN_REPOS = 9;

function repoFacts({ branch, head, survey, openPrs, sonarProject }: RepoStatus): string[] {
  const facts: string[] = [];
  if (branch && branch !== "main") facts.push(`on ${branch}`);
  if (head) facts.push(head.commit.slice(0, 7));
  if (survey) facts.push(survey.reportOnly ? `${count(survey.candidates, "finding")}, a check fails` : count(survey.candidates, "finding"));
  if (openPrs > 0) facts.push(count(openPrs, "open PR"));
  if (sonarProject) facts.push("SonarQube");
  return facts;
}

type RepoState = { words: string; tone: Tone };

function repoState(repo: RepoStatus, inShift: boolean): RepoState {
  if (repo.hold !== null) return { words: "On hold", tone: "warning" };
  if (inShift) return { words: "In this shift", tone: "info" };
  return repo.survey ? { words: "Surveyed", tone: "success" } : { words: "Not surveyed", tone: "neutral" };
}

const STATE_INK: Record<Tone, string> = {
  success: "text-success-ink",
  warning: "text-warning-ink",
  critical: "text-critical-ink",
  info: "text-ink",
  neutral: "text-muted",
};

function RepoLine({ repo, name, inShift }: Readonly<{ repo: RepoStatus; name: string; inShift: boolean }>) {
  const state = repoState(repo, inShift);
  const facts = repoFacts(repo);
  return (
    <li className="min-w-0 border-b border-line py-3 text-sm">
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium" title={repo.repo}>
          {name}
        </span>
        <span className={`shrink-0 text-xs whitespace-nowrap ${STATE_INK[state.tone]}`}>{state.words}</span>
      </span>
      {repo.hold !== null ? (
        <span className="caption mt-0.5 block truncate text-xs" title={repo.hold}>
          {repo.hold}
        </span>
      ) : (
        facts.length > 0 && <span className="caption mt-0.5 block truncate text-xs">{facts.join(" · ")}</span>
      )}
    </li>
  );
}

function RepoLines({ items, shiftRepos }: Readonly<{ items: RepoStatus[]; shiftRepos: readonly string[] }>) {
  const [all, setAll] = useState(false);
  const oneOwner = new Set(items.map(({ repo }) => repo.split("/")[0])).size === 1;
  // The shift's repositories first, then those with something to say, then the rest; each group by name.
  const rank = (repo: RepoStatus) => {
    if (shiftRepos.includes(repo.repo)) return 0;
    if (repo.survey || repo.openPrs > 0) return 1;
    return repo.hold === null ? 2 : 3;
  };
  const ordered = items.toSorted((a, b) => rank(a) - rank(b) || a.repo.localeCompare(b.repo));
  const known = ordered.filter((repo) => rank(repo) < 2).length;
  const shown = all ? ordered : ordered.slice(0, Math.max(known, Math.min(SHOWN_REPOS, ordered.length)));
  const rest = ordered.length - shown.length;
  return (
    <>
      <ul className="grid gap-x-10 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((repo) => (
          <RepoLine key={repo.repo} repo={repo} name={oneOwner ? withoutOwner(repo.repo) : repo.repo} inShift={shiftRepos.includes(repo.repo)} />
        ))}
      </ul>
      {(rest > 0 || all) && (
        <div className="mt-4">
          <Button onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${rest} more`}</Button>
        </div>
      )}
    </>
  );
}

function Repositories({ status }: Readonly<{ status: Status }>) {
  const repos = useResource(api.repos, `repos-${status.lastEvent}`);
  const shiftRepos = status.shift?.repos ?? [];
  return (
    <Loaded resource={repos} what="the repositories">
      {({ items }) => {
        const surveyed = items.filter(({ survey }) => survey).length;
        return (
          <Section title="Repositories" count={items.length} note={`${surveyed} surveyed`}>
            {items.length === 0 ? <p>No repositories are configured.</p> : <RepoLines items={items} shiftRepos={shiftRepos} />}
          </Section>
        );
      }}
    </Loaded>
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
            </div>
          </div>
          <div className="mt-12 border-t border-line pt-10">
            <Repositories status={data} />
          </div>
        </>
      )}
    </Loaded>
  );
}
