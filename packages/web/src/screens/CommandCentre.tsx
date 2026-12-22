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
  Button,
  Code,
  ConfidenceMark,
  Dot,
  Loaded,
  Meter,
  More,
  Place,
  Row,
  Rows,
  Section,
  Segmented,
  type Stage,
  Stages,
  Time,
  Verdict,
  clockOf,
  percent,
  readable,
  shortRepo,
  type Tone,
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
  if (!step && !shift) return <p className="mt-2 text-muted">Choose the repositories and the hours, and the crew works through the night.</p>;
  return (
    <p className="mt-2 text-muted">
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
const withoutOwner = shortRepo;

/** What a repository has to say for itself, in one short line. A new one says only that. */
function repoNote(repo: RepoStatus): { text: string; tone: Tone } {
  if (repo.hold !== null) return { text: `On hold: ${repo.hold}`, tone: "warning" };
  if (!repo.survey) return { text: "Not surveyed yet", tone: "neutral" };
  const facts = [count(repo.survey.candidates, "finding")];
  if (repo.openPrs > 0) facts.push(count(repo.openPrs, "open PR"));
  if (repo.branch && repo.branch !== "main") facts.push(`on ${repo.branch}`);
  return { text: facts.join(" · "), tone: "success" };
}

const NOTE_INK: Record<Tone, string> = {
  neutral: "text-muted",
  info: "text-muted",
  success: "text-muted",
  warning: "text-warning-ink",
  critical: "text-critical-ink",
};

/** A square box with a tick, drawn in the theme's colours; the real checkbox under it keeps the keyboard and the screen reader. */
function Tick({ checked, disabled, onChange }: Readonly<{ checked: boolean; disabled: boolean; onChange: (on: boolean) => void }>) {
  return (
    <span className="relative grid size-[18px] shrink-0 place-items-center">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer size-full appearance-none rounded-[5px] border-[1.5px] border-line-strong bg-sheet transition checked:border-ink checked:bg-ink"
      />
      <svg aria-hidden="true" viewBox="0 0 16 16" className="pointer-events-none absolute size-3 text-on-ink opacity-0 peer-checked:opacity-100">
        <path d="M3.5 8.5l3 3 6-7" className="fill-none stroke-current" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function RepoRow({ repo, oneOwner, checked, onToggle }: Readonly<{ repo: RepoStatus; oneOwner: boolean; checked: boolean; onToggle: (on: boolean) => void }>) {
  const held = repo.hold !== null;
  const name = oneOwner ? withoutOwner(repo.repo) : repo.repo;
  const note = repoNote(repo);
  return (
    <li className="min-w-0">
      <label
        title={held ? `On hold: ${repo.hold}` : repo.repo}
        className={`flex h-full items-center gap-3 rounded-md border bg-sheet px-3.5 py-2.5 transition ${
          checked ? "border-ink" : "border-line"
        } ${held ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:border-line-strong"}`}
      >
        <Tick checked={checked} disabled={held} onChange={onToggle} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">
              {oneOwner && <span className="sr-only">{repo.repo.slice(0, repo.repo.indexOf("/") + 1)}</span>}
              {name}
            </span>
            {repo.survey && !held && <Dot tone="success" />}
          </span>
          <span className={`caption block truncate ${NOTE_INK[note.tone]}`}>{note.text}</span>
        </span>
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
    <span className="relative block w-full sm:w-60">
      <svg aria-hidden="true" viewBox="0 0 16 16" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted">
        <circle cx="7" cy="7" r="4.5" className="fill-none stroke-current" strokeWidth="1.5" />
        <path d="M10.5 10.5L14 14" className="stroke-current" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        aria-label="Find a repository"
        placeholder="Find a repository"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
        className="h-9 w-full rounded-full border border-line-strong bg-sheet pr-4 pl-9 text-sm transition hover:border-ink focus:border-ink"
      />
    </span>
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
  return (
    <fieldset className="min-w-0">
      <legend className="float-left w-full">
        <span className="flex items-baseline justify-between gap-3">
          <span className="font-medium">Repositories</span>
          <span className="text-sm text-muted">
            <span className="font-medium text-ink">{chosen.length}</span> chosen
            {hidden > 0 && `, ${hidden} not in view`}
            {repos.length > open && ` · ${repos.length - open} on hold`}
          </span>
        </span>
      </legend>
      <div className="clear-both flex flex-wrap items-center gap-3 pt-4">
        {repos.length > 6 && <SearchBox value={query} onChange={setQuery} />}
        {counts.surveyed > 0 && counts.new > 0 && (
          <Segmented
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: `All ${counts.all}` },
              { value: "surveyed", label: `Surveyed ${counts.surveyed}` },
              { value: "new", label: `New ${counts.new}` },
            ]}
          />
        )}
        <span className="flex items-center gap-1 sm:ml-auto">
          {pickable.length > 1 && (
            <button type="button" onClick={toggleShown} className="h-9 rounded-full px-3 text-sm font-medium text-muted transition hover:text-ink">
              {selectWords}
            </button>
          )}
          {chosen.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="h-9 rounded-full px-3 text-sm font-medium text-muted transition hover:text-ink">
              Clear
            </button>
          )}
        </span>
      </div>
      {ordered.length === 0 ? (
        <p className="caption mt-4">{words ? `No repository matches “${query}”.` : "No repository here."}</p>
      ) : (
        <ul className="-mx-1 mt-4 grid max-h-[23rem] grid-cols-1 gap-2 overflow-y-auto px-1 py-1 sm:grid-cols-2 xl:grid-cols-3">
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
            <span className="mb-2 text-sm font-medium">Hours</span>
            <input
              type="number"
              min="0.5"
              max={MAX_REQUESTED_HOURS}
              step="0.5"
              required
              value={hours}
              onChange={(event) => setHours(event.target.value)}
              className="h-9 w-24 rounded-full border border-line-strong bg-sheet px-4 text-sm transition hover:border-ink focus:border-ink"
            />
          </label>
          <div role="group" aria-label="Quick hours" className="inline-flex h-9 items-center rounded-full border border-line-strong p-0.5">
            {QUICK_HOURS.map((each) => (
              <button
                key={each}
                type="button"
                aria-pressed={hours === each}
                onClick={() => setHours(each)}
                className={`h-full rounded-full px-3.5 text-sm transition ${hours === each ? "bg-ink text-on-ink" : "text-muted hover:text-ink"}`}
              >
                {each} h
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <p className="caption max-w-xs">{chosen.length === 0 ? "Choose at least one repository." : budgetText(chosen.length, status.use)}</p>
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
    <section aria-label="Start a shift" className="panel mt-8 p-5 sm:p-6">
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
    { label: "Flagged", value: counts.findings, help: open > 0 ? `${open} not checked yet` : "All checked", tone: "neutral" },
    { label: "In use", value: counts.kept, help: "Something uses it. Left alone.", tone: "success" },
    { label: "May be unused", value: counts.dead, help: "Could be removed", tone: "warning" },
    { label: "Needs you", value: counts.needDecision, help: "Approve or keep each change", tone: "warning", urgent: counts.needDecision > 0 },
    { label: "PRs ready", value: counts.readyPrs, help: `${counts.openPrs} open on GitHub`, tone: "success" },
  ];
  return (
    <div className="mt-10">
      <Stages
        label="Findings over every shift"
        stages={stages}
        note={`Counted over every shift. ${percent(counts.investigated, counts.findings)}% of the flagged code is looked at closely.`}
      />
    </div>
  );
}

function Budget({ status }: Readonly<{ status: Status }>) {
  const { model, tirion } = status.use;
  return (
    <Section title="Budget">
      <div className="panel space-y-5 p-5">
        <Meter label="Model calls" used={model.used} cap={model.cap} unit="calls" />
        <Meter label="Tirion runs" used={tirion.used} cap={tirion.cap} unit="runs" />
      </div>
    </Section>
  );
}

function Review({ finding, words }: Readonly<{ finding: FindingSummary; words: string }>) {
  return (
    <ActionLink href={findingHref(finding.repo, finding.key)}>
      {words} <span className="sr-only">{finding.symbol}</span>
    </ActionLink>
  );
}

const placeOf = (finding: FindingSummary) => <Place symbols={[finding.symbol]} path={finding.path} repo={finding.repo} />;

function DecisionRow({ finding }: Readonly<{ finding: FindingSummary }>) {
  return <Row place={placeOf(finding)} marks={<ConfidenceMark confidence={finding.confidence} compact />} action={<Review finding={finding} words="Review" />} />;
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
  if (items.length === 0) return <p className="caption">{none}</p>;
  const rest = total - items.length;
  return (
    <>
      <Rows>{items.map(children)}</Rows>
      {rest > 0 && <More onClick={onMore}>{more(rest)}</More>}
    </>
  );
}

const moreText = (step: number) => (rest: number) => (rest > step ? `Show ${step} more of ${rest}` : `Show ${rest} more`);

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

function Results({ lastEvent }: Readonly<{ lastEvent: number }>) {
  const [limit, setLimit] = useState(SHOWN_RESULTS);
  const page = useResource(() => api.findings({ limit }), `results-${lastEvent}-${limit}`);
  return (
    <Loaded resource={page} what="the findings">
      {({ items, total }) => (
        <List
          items={items}
          total={total}
          none="No findings yet. They appear once a repository is surveyed."
          more={moreText(SHOWN_RESULTS)}
          onMore={() => setLimit(limit + SHOWN_RESULTS)}
        >
          {(finding) => <ResultRow key={`${finding.repo}-${finding.key}`} finding={finding} />}
        </List>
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
            <ol className="divide-y divide-line border-y border-line">
              {items.toReversed().map(({ seq, event }) => (
                <li key={seq} className="py-3 text-sm">
                  <span className="caption flex min-w-0 gap-2">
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
                    {readable(event.message)}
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
        <span className={`caption inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap ${STATE_INK[state.tone]}`}>
          <Dot tone={state.tone} />
          {state.words}
        </span>
      </span>
      {repo.hold !== null ? (
        <span className="caption mt-0.5 block truncate" title={repo.hold}>
          {repo.hold}
        </span>
      ) : (
        facts.length > 0 && <span className="caption mt-0.5 block truncate">{facts.join(" · ")}</span>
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
        <div className="mt-2">
          <More open={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show ${rest} more`}
          </More>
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
          <div className="mt-12 grid gap-x-12 gap-y-12 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <Work status={data} />
            <div className="space-y-10">
              <Budget status={data} />
              <RecentActivity lastEvent={data.lastEvent} />
            </div>
          </div>
          <div className="mt-14">
            <Repositories status={data} />
          </div>
        </>
      )}
    </Loaded>
  );
}
