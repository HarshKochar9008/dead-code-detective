import { type FindingSummary, MAX_REQUESTED_HOURS, type RepoStatus, type Status, count, isReady } from "@dcd/contracts/browser";
import { type ReactNode, type SubmitEvent, useState } from "react";
import { type Outcome, useAction } from "../action.ts";
import { api } from "../api.ts";
import { useResource } from "../live.tsx";
import { findingHref, reportHref } from "../route.ts";
import { useStatus } from "../status.ts";
import { ActionLink, AGENT_NAMES, Badge, Button, clockOf, Code, ConfidenceMark, Icon, Link, Loaded, Meter, More, Place, readable, Row, Rows, Section, Segmented, shortRepo, type Stage, Stages, Time, type Tone, Verdict, VERDICTS } from "../ui.tsx";
/** Enough to see what the crew is doing; the rest is in the log. */
const RECENT = 8;
/** The newest few; the count says how many more there are. */
const SHOWN_DECISIONS = 5;
const SHOWN_RESULTS = 12;

function headline({ crew, shift, step, latestShift }: Status): string {
  if (crew === "never-started") return "The crew has not started yet.";
  if (crew === "down") return "The crew is down.";
  if (!shift) return latestShift ? "The crew is resting. The last shift’s report is ready." : "The crew is resting. No shift has run yet.";
  return step ? "The crew is working." : "The crew is between steps.";
}

/** A short local day and time, such as 22 Dec 23:00. */
const whenOf = (iso: string): string => `${new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" })} ${clockOf(iso)}`;

function NowLine({ status }: Readonly<{ status: Status }>) {
  const { step, shift } = status;
  if (!step && !shift) {
    const last = status.latestShift;
    if (!last) return <p className="text-muted">Choose the repositories and the hours, and the crew works through the night.</p>;
    return (
      <p className="text-muted">
        Last shift: {whenOf(last.startedAt)} to {last.endedAt ? whenOf(last.endedAt) : "now"}.{" "}
        <Link href={reportHref(last.id)}>Read the Morning Report</Link>
      </p>
    );
  }
  return (
    <p className="text-muted">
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
    <div className="flex flex-col items-end">
      <Button onClick={() => void run(api.stop, reload)} disabled={busy || asked}>
        <Icon name="stop" />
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
const withoutOwner = shortRepo;

/** What a repository has to say for itself, in one short line. A new one says only that. */
function repoNote(repo: RepoStatus): string {
  if (!repo.survey) return "Not surveyed yet";
  const findings = repo.survey.candidates === 0 ? "No findings" : count(repo.survey.candidates, "finding");
  const prs = repo.openPrs === 0 ? "no open PRs" : count(repo.openPrs, "open PR");
  return `${findings}, ${prs}`;
}

/** A square box with a tick, drawn in the theme's colours; the real checkbox under it keeps the keyboard and the screen reader. */
function Tick({ checked, disabled, onChange }: Readonly<{ checked: boolean; disabled: boolean; onChange: (on: boolean) => void }>) {
  return (
    <span className="relative mt-0.5 grid size-5 shrink-0 place-items-center">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer size-full appearance-none rounded-[4px] border-[1.5px] border-ink bg-sheet transition checked:bg-ink disabled:border-line disabled:bg-soft"
      />
      <svg aria-hidden="true" viewBox="0 0 16 16" className="pointer-events-none absolute size-3.5 text-canvas opacity-0 peer-checked:opacity-100">
        <path d="M3.5 8.5l3 3 6-7" className="fill-none stroke-current" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** The columns of the repository table, shared by its head and its rows. Phones keep the box and the name. */
const REPO_COLUMNS = "grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 px-4 sm:grid-cols-[auto_minmax(0,1fr)_11rem_9rem]";

function RepoRow({ repo, oneOwner, checked, onToggle }: Readonly<{ repo: RepoStatus; oneOwner: boolean; checked: boolean; onToggle: (on: boolean) => void }>) {
  const held = repo.hold !== null;
  const name = oneOwner ? withoutOwner(repo.repo) : repo.repo;
  const where = [repo.branch ?? "main", repo.head?.commit.slice(0, 7)].filter(Boolean).join(" · ");
  return (
    <li>
      <label
        title={held ? `On hold: ${repo.hold}` : repo.repo}
        className={`${REPO_COLUMNS} py-2.5 transition ${checked ? "bg-brand-soft" : ""} ${
          held ? "cursor-not-allowed text-muted" : "cursor-pointer hover:bg-soft"
        }`}
      >
        <Tick checked={checked} disabled={held} onChange={onToggle} />
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-semibold">
              {oneOwner && <span className="sr-only">{repo.repo.slice(0, repo.repo.indexOf("/") + 1)}</span>}
              {name}
            </span>
            {repo.survey?.reportOnly && <Badge tone="critical">A check fails</Badge>}
            {held && <Badge>On hold</Badge>}
          </span>
          {held && <span className="block truncate text-xs">{repo.hold}</span>}
          <span className="block truncate text-xs text-muted sm:hidden">{repoNote(repo)}</span>
        </span>
        <span className={`hidden truncate text-sm sm:block ${repo.survey ? "" : "text-muted"}`}>{repoNote(repo)}</span>
        <span className="hidden truncate font-mono text-xs text-muted sm:block">{where}</span>
      </label>
    </li>
  );
}

type RepoFilter = "all" | "surveyed" | "new";

const FILTERS: Record<RepoFilter, (repo: RepoStatus) => boolean> = {
  all: () => true,
  surveyed: (repo) => repo.survey !== null && repo.survey !== undefined,
  new: (repo) => !repo.survey,
};

function SearchBox({ value, onChange }: Readonly<{ value: string; onChange: (value: string) => void }>) {
  return (
    <input
      type="search"
      aria-label="Find a repository"
      placeholder="Find a repository"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
      className="field min-w-48 flex-1"
    />
  );
}

function RepoChoice({ repos, chosen, onChange }: Readonly<{ repos: RepoStatus[]; chosen: string[]; onChange: (repos: string[]) => void }>) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RepoFilter>("all");
  const oneOwner = new Set(repos.map(({ repo }) => repo.split("/")[0])).size === 1;
  const words = query.trim().toLowerCase();
  const shown = repos.filter((repo) => FILTERS[filter](repo) && repo.repo.toLowerCase().includes(words));
  // Surveyed first, most findings first, then new ones, then those on hold; ties by name.
  const rank = (repo: RepoStatus) => (repo.hold === null ? 0 : 2) + (repo.survey ? 0 : 1);
  const ordered = shown.toSorted(
    (a, b) => rank(a) - rank(b) || (b.survey?.candidates ?? 0) - (a.survey?.candidates ?? 0) || a.repo.localeCompare(b.repo),
  );
  const open = repos.filter(({ hold }) => hold === null).length;
  const pickable = ordered.filter(({ hold }) => hold === null).map(({ repo }) => repo);
  const allShownChosen = pickable.length > 0 && pickable.every((repo) => chosen.includes(repo));
  const hidden = chosen.filter((repo) => !ordered.some((each) => each.repo === repo)).length;
  const toggle = (repo: string, on: boolean) => onChange(on ? [...chosen, repo] : chosen.filter((each) => each !== repo));
  const toggleShown = () =>
    onChange(allShownChosen ? chosen.filter((repo) => !pickable.includes(repo)) : [...new Set([...chosen, ...pickable])]);
  let selectWords = pickable.length === open ? "Select all" : `Select these ${pickable.length}`;
  if (allShownChosen) selectWords = "Unselect these";
  const counts = { all: repos.length, surveyed: repos.filter(FILTERS.surveyed).length, new: repos.filter(FILTERS.new).length };
  const notes = [repos.length > open && `${repos.length - open} on hold`, hidden > 0 && `${hidden} chosen not in view`].filter(Boolean);
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="sr-only">Repositories</legend>
      <div className="flex flex-wrap items-center gap-2">
        {repos.length > 6 && <SearchBox value={query} onChange={setQuery} />}
        {counts.surveyed > 0 && counts.new > 0 && (
          <Segmented
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: `All (${counts.all})` },
              { value: "surveyed", label: `Surveyed (${counts.surveyed})` },
              { value: "new", label: `New (${counts.new})` },
            ]}
          />
        )}
      </div>
      <div className="overflow-hidden rounded-[10px] border border-line">
        <div className={`${REPO_COLUMNS} border-b border-line bg-soft py-2 text-xs font-semibold text-muted`}>
          <span aria-hidden="true" className="w-5" />
          <span>Repository</span>
          <span className="hidden sm:block">Findings</span>
          <span className="hidden sm:block">Branch</span>
        </div>
        {ordered.length === 0 ? (
          <p className="px-4 py-6 text-center text-muted">{words ? `No repository matches “${query}”.` : "No repository here."}</p>
        ) : (
          <ul className="max-h-[24rem] divide-y divide-line overflow-y-auto">
            {ordered.map((repo) => (
              <RepoRow key={repo.repo} repo={repo} oneOwner={oneOwner} checked={chosen.includes(repo.repo)} onToggle={(on) => toggle(repo.repo, on)} />
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        <span>{notes.length > 0 ? notes.join(" · ") : `${count(ordered.length, "repository").replace(/ys$/, "ies")} shown`}</span>
        <span className="flex gap-4">
          {pickable.length > 1 && (
            <button type="button" onClick={toggleShown} className="font-semibold text-link hover:underline">
              {selectWords}
            </button>
          )}
          {chosen.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="font-semibold text-link hover:underline">
              Clear
            </button>
          )}
        </span>
      </div>
    </fieldset>
  );
}

function budgetText(chosen: number, { model, tirion }: Status["use"]): string {
  const calls = `${model.cap - model.used} model calls and ${tirion.cap - tirion.used} patch runs`;
  if (chosen <= 1) return `The shift may use ${calls}.`;
  return `${chosen} repositories share ${calls}, about ${Math.floor((model.cap - model.used) / chosen)} calls each.`;
}

/** The chosen repositories by name, the first few, and how many more. */
function Chosen({ chosen }: Readonly<{ chosen: string[] }>) {
  const SHOWN = 6;
  if (chosen.length === 0) return <p className="text-muted">Tick the repositories the crew should work on.</p>;
  return (
    <ul aria-label="Chosen repositories" className="flex flex-wrap gap-1.5">
      {chosen.slice(0, SHOWN).map((repo) => (
        <li key={repo}>
          <span className="tag bg-sheet shadow-[inset_0_0_0_1px_var(--color-line)]">{withoutOwner(repo)}</span>
        </li>
      ))}
      {chosen.length > SHOWN && (
        <li>
          <span className="tag bg-sheet text-muted shadow-[inset_0_0_0_1px_var(--color-line)]">+{chosen.length - SHOWN} more</span>
        </li>
      )}
    </ul>
  );
}

function StartForm({ repos, status }: Readonly<{ repos: RepoStatus[]; status: Status }>) {
  const [chosen, setChosenState] = useState(() => savedChoice(repos));
  const [hours, setHours] = useState("7");
  const { busy, outcome, run } = useAction();
  const { reload } = useStatus();
  const waiting = status.waitingCommands.includes("start");
  if (repos.length === 0) return <p className="text-muted">No repositories are configured. List them in repos.json, then start a shift.</p>;
  const setChosen = (next: string[]) => {
    setChosenState(next);
    remember(next);
  };
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void run(() => api.start({ repos: chosen, hours: Number(hours) }), reload);
  };
  return (
    <form onSubmit={submit} className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <RepoChoice repos={repos} chosen={chosen} onChange={setChosen} />
      <aside aria-label="Your shift" className="flex flex-col gap-4 rounded-[10px] border border-line bg-soft p-4 lg:sticky lg:top-4">
        <div className="flex flex-col gap-2">
          <h3 className="flex items-baseline justify-between">
            Your shift <span className="text-sm font-normal text-muted">{count(chosen.length, "repository").replace(/ys$/, "ies")}</span>
          </h3>
          <Chosen chosen={chosen} />
        </div>
        <div className="flex flex-col gap-1.5 border-t border-line pt-4">
          <label htmlFor="shift-hours" className="text-sm font-semibold">
            Hours
          </label>
          <div className="flex gap-2">
            <input
              id="shift-hours"
              type="number"
              min="0.5"
              max={MAX_REQUESTED_HOURS}
              step="0.5"
              required
              value={hours}
              onChange={(event) => setHours(event.target.value)}
              className="field w-16"
            />
            <div role="group" aria-label="Quick hours" className="flex flex-1 gap-1.5">
              {QUICK_HOURS.map((each) => (
                <button key={each} type="button" aria-pressed={hours === each} onClick={() => setHours(each)} className="pill flex-1 justify-center px-0">
                  {each} h
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="text-sm text-muted">{chosen.length === 0 ? "Choose at least one repository." : budgetText(chosen.length, status.use)}</p>
        <Button type="submit" primary wide disabled={busy || waiting || chosen.length === 0}>
          <Icon name="play" />
          {waiting ? "Start asked for" : "Start a shift"}
        </Button>
        <Said outcome={outcome} />
      </aside>
    </form>
  );
}

function StartPanel({ status }: Readonly<{ status: Status }>) {
  const repos = useResource(api.repos, "repos");
  return (
    <section id="start" aria-label="Start a shift" className="card scroll-mt-6 p-5">
      <h2>Start a shift</h2>
      <p className="mt-1 mb-4 text-muted">The crew works until the time is up or you ask it to stop. It only ever opens draft pull requests.</p>
      <Loaded resource={repos} what="the repositories">
        {({ items }) => <StartForm repos={items} status={status} />}
      </Loaded>
    </section>
  );
}

/** The same five stages as the Morning Report, counted over every shift. */
function Overview({ status }: Readonly<{ status: Status }>) {
  const { counts } = status;
  const open = Math.max(0, counts.findings - counts.dead - counts.kept);
  const stages: Stage[] = [
    {
      label: "Flagged",
      value: counts.findings,
      help: open > 0 ? `Code that looks unused at first glance. ${open} not checked yet.` : "Code that looks unused at first glance.",
      tone: "info",
    },
    { label: "In use", value: counts.kept, help: "Something still uses it. Left alone.", tone: "success" },
    { label: "May be unused", value: counts.dead, help: "Nothing found that uses it.", tone: "warning" },
    { label: "Needs you", value: counts.needDecision, help: "Waiting for you to approve or reject.", tone: "warning", urgent: counts.needDecision > 0 },
    { label: "PRs ready", value: counts.readyPrs, help: "Draft pull requests to review on GitHub.", tone: "success" },
  ];
  return <Stages label="Findings over every shift" stages={stages} />;
}

function Budget({ status }: Readonly<{ status: Status }>) {
  const { model, tirion } = status.use;
  return (
    <Section title="Budget, last shift">
      <div className="card space-y-4 p-4">
        <Meter label="AI model calls" used={model.used} cap={model.cap} unit="calls" />
        <Meter label="Patch runs" used={tirion.used} cap={tirion.cap} unit="runs" />
      </div>
    </Section>
  );
}

function Review({ finding, words }: Readonly<{ finding: FindingSummary; words: string }>) {
  return (
    <ActionLink href={findingHref(finding.repo, finding.key)}>
      {words} <span className="sr-only">{finding.symbol}</span>
      <Icon name="arrow" />
    </ActionLink>
  );
}

const placeOf = (finding: FindingSummary) => <Place symbols={[finding.symbol]} path={finding.path} repo={finding.repo} withRepo={false} />;

const RepoMark = ({ repo }: Readonly<{ repo: string }>) => <span className="w-28 truncate text-sm">{withoutOwner(repo)}</span>;

function DecisionRow({ finding }: Readonly<{ finding: FindingSummary }>) {
  return (
    <Row
      place={placeOf(finding)}
      marks={
        <>
          <RepoMark repo={finding.repo} />
          <span className="w-40">
            <ConfidenceMark confidence={finding.confidence} compact />
          </span>
        </>
      }
      action={<Review finding={finding} words="Review" />}
    />
  );
}

function PrMark({ finding }: Readonly<{ finding: FindingSummary }>) {
  const pr = finding.unit?.pr;
  return <span className={`w-14 text-sm ${pr && isReady(pr) ? "text-success-ink" : "text-muted"}`}>{pr ? `PR #${pr.number}` : "No PR"}</span>;
}

function ResultRow({ finding }: Readonly<{ finding: FindingSummary }>) {
  return (
    <Row
      place={placeOf(finding)}
      marks={
        <>
          <RepoMark repo={finding.repo} />
          <Verdict status={finding.status} />
          <PrMark finding={finding} />
        </>
      }
      action={<Review finding={finding} words="Details" />}
    />
  );
}

function List<Item>({
  items,
  total,
  none,
  more,
  onMore,
  children,
}: Readonly<{ items: Item[]; total: number; none: string; more: (rest: number) => string; onMore: () => void; children: (item: Item) => ReactNode }>) {
  if (items.length === 0) return <p className="card px-4 py-4 text-muted">{none}</p>;
  const rest = total - items.length;
  return (
    <div className="flex flex-col">
      <Rows>{items.map(children)}</Rows>
      {rest > 0 && <More onClick={onMore}>{more(rest)}</More>}
    </div>
  );
}

const moreText = (step: number) => (rest: number) => (rest > step ? `Show ${step} more (${rest} left)` : `Show ${rest} more`);

function Decisions({ needed }: Readonly<{ needed: number }>) {
  const [limit, setLimit] = useState(SHOWN_DECISIONS);
  const page = useResource(() => api.findings({ needsDecision: "true", limit }), `decisions-${needed}-${limit}`);
  return (
    <Loaded resource={page} what="the findings that wait for you">
      {({ items, total }) => (
        <List items={items} total={total} none="Nothing waits for you." more={moreText(SHOWN_DECISIONS * 2)} onMore={() => setLimit(limit + SHOWN_DECISIONS * 2)}>
          {(finding) => <DecisionRow key={finding.key} finding={finding} />}
        </List>
      )}
    </Loaded>
  );
}

type VerdictFilter = "all" | keyof typeof VERDICTS;
const VERDICT_FILTERS: { value: VerdictFilter; label: string }[] = [
  { value: "all", label: "All" },
  ...(["dead", "kept", "candidate"] as const).map((value) => ({ value, label: VERDICTS[value].words })),
];

function Results({ lastEvent }: Readonly<{ lastEvent: number }>) {
  const [limit, setLimit] = useState(SHOWN_RESULTS);
  const [verdict, setVerdict] = useState<VerdictFilter>("all");
  const page = useResource(
    () => api.findings({ limit, ...(verdict !== "all" && { status: verdict }) }),
    `results-${lastEvent}-${limit}-${verdict}`,
  );
  const choose = (next: VerdictFilter) => {
    setVerdict(next);
    setLimit(SHOWN_RESULTS);
  };
  return (
    <>
      <div className="mb-3.5">
        <Segmented label="Verdict" value={verdict} onChange={choose} options={VERDICT_FILTERS} />
      </div>
      <Loaded resource={page} what="the findings">
      {({ items, total }) => (
        <List
          items={items}
          total={total}
          none={verdict === "all" ? "No findings yet. They appear once a repository is surveyed." : "No findings with this verdict yet."}
          more={moreText(SHOWN_RESULTS)}
          onMore={() => setLimit(limit + SHOWN_RESULTS)}
        >
          {(finding) => <ResultRow key={`${finding.repo}-${finding.key}`} finding={finding} />}
        </List>
      )}
      </Loaded>
    </>
  );
}

type View = "decisions" | "results";

function Work({ status }: Readonly<{ status: Status }>) {
  // With nothing to decide, the findings are what there is to see.
  const [view, setView] = useState<View>(status.counts.needDecision > 0 ? "decisions" : "results");
  const decisions = view === "decisions";
  return (
    <section id="work" aria-labelledby="work-title" className="flex min-w-0 scroll-mt-6 flex-col gap-3.5">
      <h2 id="work-title" className="sr-only">
        {decisions ? "Pending decisions" : "Investigation results, newest first"}
      </h2>
      <Segmented
        label="Choose a view"
        value={view}
        onChange={setView}
        options={[
          { value: "decisions", label: `Pending decisions (${status.counts.needDecision})` },
          { value: "results", label: `All findings (${status.counts.findings})` },
        ]}
      />
      {decisions ? <Decisions needed={status.counts.needDecision} /> : <Results lastEvent={status.lastEvent} />}
    </section>
  );
}

const isToday = (iso: string): boolean => new Date(iso).toDateString() === new Date().toDateString();
/** A short local date, such as 17 Dec, for activity of another day. */
const dayOf = (iso: string): string => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });

function RecentActivity({ lastEvent }: Readonly<{ lastEvent: number }>) {
  const page = useResource(() => api.events(Math.max(0, lastEvent - RECENT), RECENT), `events-${lastEvent}`);
  return (
    <Section title="Recent activity">
      <Loaded resource={page} what="the activity">
        {({ items }) =>
          items.length === 0 ? (
            <p className="card px-4 py-3 text-muted">Nothing has happened yet.</p>
          ) : (
            <ol className="card max-h-[20rem] divide-y divide-line overflow-y-auto">
              {items.toReversed().map(({ seq, event }) => (
                <li key={seq} className="px-4 py-2.5">
                  <p className="flex min-w-0 items-baseline gap-1.5 text-xs text-muted">
                    {!isToday(event.ts) && <span>{dayOf(event.ts)}</span>}
                    <Time iso={event.ts} />
                    <span aria-hidden="true">·</span>
                    <strong className="text-ink">{AGENT_NAMES[event.agent]}</strong>
                    {event.repo && (
                      <span className="min-w-0 truncate" title={event.repo}>
                        {withoutOwner(event.repo)}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-sm [overflow-wrap:anywhere]" title={readable(event.message)}>
                    {readable(event.message)}
                  </p>
                </li>
              ))}
            </ol>
          )
        }
      </Loaded>
    </Section>
  );
}

/** The one thing that waits for a person, above everything else. */
function Attention({ waiting }: Readonly<{ waiting: number }>) {
  return (
    <section
      aria-label="Waiting for you"
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-[10px] border-[1.5px] border-brand bg-brand-soft px-5 py-4"
    >
      <p className="text-heading font-bold">
        {count(waiting, "change")} {waiting === 1 ? "is" : "are"} waiting for your decision
      </p>
      <a href="#work" className="btn btn-main">
        Start reviewing
        <Icon name="arrow" />
      </a>
    </section>
  );
}

const CREW_TAGS: Record<Status["crew"], { words: string; tone: Tone }> = {
  up: { words: "Crew is up", tone: "success" },
  down: { words: "Crew is down", tone: "critical" },
  "never-started": { words: "Crew not started", tone: "neutral" },
};

function CrewState({ status }: Readonly<{ status: Status }>) {
  const tag = CREW_TAGS[status.crew];
  const shiftWords = status.shift ? `Shift running until ${clockOf(status.shift.endsAt)}` : "No shift running";
  return (
    <section aria-label="Crew status" className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
      <div className="flex min-w-0 flex-[1_1_520px] flex-col gap-2.5">
        <p className="flex flex-wrap gap-2">
          <Badge tone={tag.tone}>{tag.words}</Badge>
          <Badge>{shiftWords}</Badge>
        </p>
        <h1 aria-live="polite" className="text-title font-extrabold tracking-[-0.025em]">
          {headline(status)}
        </h1>
        <NowLine status={status} />
      </div>
      {status.shift ? (
        <StopShift status={status} />
      ) : (
        <a href="#start" className="btn">
          <Icon name="play" />
          Start a shift
        </a>
      )}
    </section>
  );
}

export function CommandCentre() {
  const status = useStatus();
  return (
    <Loaded resource={status} what="the crew's status">
      {(data) => {
        // What waits for a person comes before planning the next night.
        const waitsForYou = data.counts.needDecision > 0;
        const startPanel = data.shift ? null : <StartPanel status={data} />;
        return (
          <>
            {waitsForYou && <Attention waiting={data.counts.needDecision} />}
            <CrewState status={data} />
            <Overview status={data} />
            {!waitsForYou && startPanel}
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
              <Work status={data} />
              <aside className="flex flex-col gap-6">
                <Budget status={data} />
                <RecentActivity lastEvent={data.lastEvent} />
              </aside>
            </div>
            {waitsForYou && startPanel}
          </>
        );
      }}
    </Loaded>
  );
}
