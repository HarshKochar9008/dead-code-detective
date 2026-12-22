import type { Agent, Confidence } from "@dcd/contracts/browser";
import type { MouseEvent, ReactNode } from "react";
import { errorText } from "./api.ts";
import type { Resource } from "./live.tsx";
import { navigate } from "./route.ts";

export const AGENT_NAMES: Record<Agent, string> = {
  scout: "Scout",
  archaeologist: "Archaeologist",
  investigator: "Investigator",
  cleaner: "Cleaner",
  "test-engineer": "Test Engineer",
  auditor: "Auditor",
  system: "System",
};

/** Local time, such as 02:44 or 02:44:03. */
export function clockOf(iso: string, withSeconds = false): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(withSeconds && { second: "2-digit" }),
  });
}

/** Local date and time, such as 19 December 2026, 06:00. */
export function momentOf(iso: string): string {
  return `${new Date(iso).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}, ${clockOf(iso)}`;
}

export function Time({ iso, withSeconds = false }: Readonly<{ iso: string; withSeconds?: boolean }>) {
  return (
    <time dateTime={iso} className="font-mono">
      {clockOf(iso, withSeconds)}
    </time>
  );
}

/** A link inside the dashboard, which changes the screen without loading the page again. */
export function Link({ href, children, className, title }: Readonly<{ href: string; children: ReactNode; className?: string; title?: string }>) {
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  };
  return (
    <a href={href} onClick={follow} className={className} title={title}>
      {children}
    </a>
  );
}

/** A pull request's address, but only one on GitHub over https. A repository could store anything there. */
export function safePrUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "github.com" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

export function PrLink({ number, url }: Readonly<{ number: number; url: string }>) {
  const safe = safePrUrl(url);
  if (safe === undefined) return <span>#{number}</span>;
  return (
    <a href={safe} rel="noreferrer noopener" target="_blank">
      #{number} on GitHub
    </a>
  );
}

export type Tone = "neutral" | "info" | "success" | "warning" | "critical";

const TEXT_TONES: Record<Tone, string> = {
  neutral: "text-muted",
  info: "text-ink",
  success: "text-success-ink",
  warning: "text-warning-ink",
  critical: "text-critical-ink",
};

const DOT_TONES: Record<Tone, string> = {
  neutral: "bg-line-strong",
  info: "bg-ink",
  success: "bg-success",
  warning: "bg-warning",
  critical: "bg-critical",
};

/** A coloured dot. It only repeats what the text next to it says. */
export function Dot({ tone, pulse = false }: Readonly<{ tone: Tone; pulse?: boolean }>) {
  return (
    <span aria-hidden="true" className="relative inline-flex size-2 shrink-0">
      {pulse && <span className={`absolute inset-0 animate-ping rounded-full opacity-60 ${DOT_TONES[tone]}`} />}
      <span className={`relative size-2 rounded-full ${DOT_TONES[tone]}`} />
    </span>
  );
}

/** A soft grey pill. A tone colours its dot and, for a warning or worse, its words. */
export function Badge({ tone = "neutral", dot = false, children }: Readonly<{ tone?: Tone; dot?: boolean; children: ReactNode }>) {
  const words = tone === "neutral" || tone === "info" ? "text-ink" : TEXT_TONES[tone];
  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-soft px-3 py-1 text-sm ${words}`}>
      {dot && <Dot tone={tone} />}
      {children}
    </span>
  );
}

const LEVELS: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };
const LABELS: Record<Confidence, string> = { high: "High", medium: "Medium", low: "Low" };

/** Three bars, as many filled as the level, with the level in words. */
function Bars({ level }: Readonly<{ level: number }>) {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3.5">
      {[1, 2, 3].map((step) => (
        <rect key={step} x={step * 4 - 4} y={12 - step * 3.5} width="2.6" height={step * 3.5} rx="0.8" className={step <= level ? "fill-ink" : "fill-line-strong"} />
      ))}
    </svg>
  );
}

/** How sure the crew is that the code is dead. */
export function ConfidenceMark({ confidence, compact = false }: Readonly<{ confidence: Confidence | null; compact?: boolean }>) {
  if (confidence === null) return <Badge>No confidence</Badge>;
  // In a list, the word "confidence" is left to screen readers so that the row stays on one line.
  const noun = compact ? <span className="sr-only"> confidence</span> : " confidence";
  return (
    <Badge>
      <Bars level={LEVELS[confidence]} />
      <span>
        {LABELS[confidence]}
        {noun}
      </span>
    </Badge>
  );
}

export function Code({ children }: Readonly<{ children: ReactNode }>) {
  return <code className="rounded-sm bg-soft px-1 py-px font-mono text-[0.85em]">{children}</code>;
}

/** A tile with a file's extension, in the place a list would put a picture. */
export function FileTile({ path }: Readonly<{ path: string }>) {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.slice(0, 3).toUpperCase() ?? "";
  return (
    <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-md bg-soft font-mono text-xs font-semibold text-muted">
      {extension || "·"}
    </span>
  );
}

const NOTICE_TONES = {
  warning: "bg-warning-soft text-warning-ink",
  critical: "bg-critical-soft text-critical-ink",
  info: "bg-soft text-ink",
} as const;

/** A message on a soft fill. Its role is set by whoever uses it. */
export function Notice({ tone, role, children }: Readonly<{ tone: keyof typeof NOTICE_TONES; role?: "alert" | "status"; children: ReactNode }>) {
  return (
    <div role={role} className={`rounded-lg px-4 py-3 text-sm ${NOTICE_TONES[tone]}`}>
      {children}
    </div>
  );
}

function Stale({ error, loadedAt }: Readonly<{ error: unknown; loadedAt: Date | undefined }>) {
  const since = loadedAt ? ` What you see is from ${clockOf(loadedAt.toISOString(), true)}.` : "";
  return (
    <div className="mb-4">
      <Notice tone="warning" role="status">
        Not up to date: {errorText(error)}
        {since}
      </Notice>
    </div>
  );
}

/** A loading line, an error, or the data, with a warning when it could not be loaded again. */
export function Loaded<Data>({ resource, what, children }: Readonly<{ resource: Resource<Data>; what: string; children: (data: Data) => ReactNode }>) {
  const { data, error, loadedAt } = resource;
  if (data === undefined) {
    if (error !== undefined) {
      return (
        <Notice tone="critical" role="alert">
          Could not load {what}. {errorText(error)}
        </Notice>
      );
    }
    return (
      <p role="status" className="caption">
        Loading {what}…
      </p>
    );
  }
  return (
    <>
      {error !== undefined && <Stale error={error} loadedAt={loadedAt} />}
      {children(data)}
    </>
  );
}

/** A titled part of a page, with an optional count, note and action at the right. No box around it. */
export function Section({
  title,
  children,
  className = "",
  count,
  note,
  action,
}: Readonly<{ title: ReactNode; children: ReactNode; className?: string; count?: number; note?: ReactNode; action?: ReactNode }>) {
  return (
    <section className={className}>
      <header className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2>
          {title}
          {count !== undefined && <span className="sr-only">: {count}</span>}
        </h2>
        {(count !== undefined || note) && (
          <p aria-hidden={note ? undefined : true} className="caption border-l border-line pl-4">
            {count !== undefined && <span className="font-semibold text-ink">{count} total</span>}
            {count !== undefined && note ? ", " : ""}
            {note}
          </p>
        )}
        {action && <div className="ml-auto">{action}</div>}
      </header>
      {children}
    </section>
  );
}

/** Rows of a label and a value. */
export function Facts({ rows }: Readonly<{ rows: [string, ReactNode][] }>) {
  return (
    <dl className="grid grid-cols-[minmax(7.5rem,auto)_minmax(0,1fr)] text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="caption border-b border-line py-2.5 pr-4">{label}</dt>
          <dd className="min-w-0 border-b border-line py-2.5 [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A share from 0 to 1 as a whole percentage; nothing to share is 0. */
export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, part / whole)) * 100);
}

const METER_FILLS: Record<Tone, string> = {
  neutral: "bg-line-strong",
  info: "bg-ink",
  success: "bg-success",
  warning: "bg-warning",
  critical: "bg-critical",
};

/** How much of a budget is spent: the words say it, the bar repeats it. Amber from 75% spent, red from 95%. */
export function Meter({ label, used, cap, unit }: Readonly<{ label: string; used: number; cap: number; unit: string }>) {
  const spent = percent(used, cap);
  const left = Math.max(0, cap - used);
  let tone: Tone = "neutral";
  if (cap > 0 && spent >= 95) tone = "critical";
  else if (cap > 0 && spent >= 75) tone = "warning";
  return (
    <div>
      <p className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className={TEXT_TONES[tone === "neutral" ? "info" : tone]}>
          {cap > 0 ? `${left} ${unit} left` : "No budget"}
        </span>
      </p>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={used}
        aria-valuetext={`${used} of ${cap} used`}
        className="mt-2 h-2 overflow-hidden rounded-full bg-sheet"
      >
        <span className={`block h-full rounded-full ${METER_FILLS[tone]}`} style={{ width: `${spent}%` }} />
      </div>
      <p className="caption mt-1.5">
        {used} of {cap} used
      </p>
    </div>
  );
}

/**
 * The one set of words and colours for where a finding stands, used on every screen. Amber asks for a look, green is settled
 * or ready, grey is not decided yet.
 */
export const VERDICTS: Record<"candidate" | "dead" | "kept", { words: string; tone: Tone }> = {
  candidate: { words: "Not checked yet", tone: "neutral" },
  dead: { words: "May be unused", tone: "warning" },
  kept: { words: "In use", tone: "success" },
};

export function Verdict({ status }: Readonly<{ status: keyof typeof VERDICTS }>) {
  const { words, tone } = VERDICTS[status];
  return (
    <Badge tone={tone} dot>
      {words}
    </Badge>
  );
}

export interface Stage {
  label: string;
  value: number;
  help: ReactNode;
  tone: Tone;
  /** Draws the eye: the one stage that asks for a person. */
  urgent?: boolean;
  action?: ReactNode;
}

/** The same five steps on every screen, left to right: flagged, in use, may be unused, needs you, pull requests. */
export function Stages({ stages, label, note }: Readonly<{ stages: Stage[]; label: string; note?: ReactNode }>) {
  return (
    <section aria-label={label}>
      <ol className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {stages.map((stage) => (
          <li key={stage.label} className={`panel flex flex-col p-5 last:odd:col-span-2 lg:last:odd:col-span-1 ${stage.urgent ? "ring-1 ring-warning/70" : ""}`}>
            <p className="flex items-center gap-2 text-sm">
              <Dot tone={stage.tone} />
              {stage.label}
            </p>
            <p className="stat mt-3">{stage.value}</p>
            <p className="caption mt-2">{stage.help}</p>
            {stage.action && <div className="mt-auto pt-4">{stage.action}</div>}
          </li>
        ))}
      </ol>
      {note && <div className="caption mt-3">{note}</div>}
    </section>
  );
}

/** Reasons come from tools and the model, and often carry Markdown backticks. */
export function plain(text: string): string {
  return text.replace(/`+/g, "").trim();
}

/** Ends with a full stop, so that the next sentence does not run on from it. */
export function sentence(text: string): string {
  return text === "" || /[.!?]$/.test(text) ? text : `${text}.`;
}

/** A log line for people: step names such as await_approval lose their underscores, and backticks go. */
export function readable(text: string): string {
  return plain(text).replace(/(?<![\w/.-])[a-z]+_[a-z_]+(?![\w/.-])/g, (word) => word.replaceAll("_", " "));
}

/** The repository's name without its owner, which every row would repeat. */
export function shortRepo(repo: string): string {
  return repo.slice(repo.indexOf("/") + 1);
}

function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}

/**
 * What a row is about, in one shape on every screen: a tile with the file's kind, the code's name, and where it lives. When
 * the finding is the whole file, the name is the file's and the path is not said twice.
 */
export function Place({ symbols, path, repo }: Readonly<{ symbols: string[]; path: string | null; repo: string }>) {
  const file = path ?? "";
  const names = symbols.filter((symbol) => symbol !== "" && symbol !== file && symbol !== fileName(file));
  const title = names.length > 0 ? names.join(", ") : fileName(file) || shortRepo(repo);
  const where = names.length > 0 ? file : file.slice(0, Math.max(0, file.length - fileName(file).length)).replace(/\/$/, "");
  return (
    <span className="flex min-w-0 items-center gap-4">
      <FileTile path={file} />
      <span className="min-w-0">
        <span className="block truncate font-medium" title={title}>
          {title}
        </span>
        <span className="caption block truncate" title={`${file} in ${repo}`}>
          {where && <span className="font-mono">{where}</span>}
          {where ? " · " : ""}
          {shortRepo(repo)}
        </span>
      </span>
    </span>
  );
}

/**
 * One row of a list: the place on the left; marks such as a verdict and an action on the right; more under it, lined up with
 * the name. Phones keep the action and drop the marks.
 */
export function Row({ place, marks, action, children }: Readonly<{ place: ReactNode; marks?: ReactNode; action?: ReactNode; children?: ReactNode }>) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-3.5">
      {place}
      <span className="flex items-center gap-3">
        {marks && <span className="hidden items-center gap-3 sm:flex">{marks}</span>}
        {action}
      </span>
      {children && <div className="col-span-2 min-w-0 pl-14 text-sm">{children}</div>}
    </li>
  );
}

/** Rows split by hairlines. */
export function Rows({ children, label }: Readonly<{ children: ReactNode; label?: string }>) {
  return (
    <ul aria-label={label} className="divide-y divide-line border-y border-line">
      {children}
    </ul>
  );
}

const MORE = "inline-flex h-9 items-center gap-1.5 rounded-full text-sm font-medium text-muted transition hover:text-ink";

function Chevron({ open = false }: Readonly<{ open?: boolean }>) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}>
      <path d="M4 6l4 4 4-4" className="fill-none stroke-current" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The one way to show more of a list that the page loads or holds. */
export function More({ children, onClick, open = false }: Readonly<{ children: ReactNode; onClick: () => void; open?: boolean }>) {
  return (
    <button type="button" onClick={onClick} className={`${MORE} mt-2`}>
      {children}
      <Chevron open={open} />
    </button>
  );
}

/** The same control, for text that is already on the page and folded away. */
export function Fold({ summary, children, className = "" }: Readonly<{ summary: ReactNode; children: ReactNode; className?: string }>) {
  return (
    <details className={`group ${className}`}>
      <summary className={`${MORE} list-none [&::-webkit-details-marker]:hidden`}>
        {summary}
        <span className="transition-transform group-open:rotate-180">
          <Chevron />
        </span>
      </summary>
      <div className="mt-1">{children}</div>
    </details>
  );
}

/** Two or more choices side by side, one of them pressed. */
export function Segmented<Value extends string>({
  label,
  options,
  value,
  onChange,
}: Readonly<{ label: string; options: { value: Value; label: string }[]; value: Value; onChange: (value: Value) => void }>) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-9 items-center rounded-full border border-line p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`h-full rounded-full px-4 text-sm transition ${option.value === value ? "bg-ink text-on-ink" : "text-muted hover:text-ink"}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const BUTTON =
  "inline-flex h-9 items-center justify-center gap-2 rounded-full px-5 text-sm font-medium whitespace-nowrap transition active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40";

const BUTTON_LOOKS = {
  primary: "bg-ink text-on-ink enabled:hover:bg-accent-strong",
  secondary: "border border-line-strong bg-sheet text-ink enabled:hover:border-ink",
} as const;

export function Button({
  children,
  onClick,
  disabled = false,
  primary = false,
  type = "button",
}: Readonly<{
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  primary?: boolean;
  type?: "button" | "submit";
}>) {
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`${BUTTON} ${BUTTON_LOOKS[primary ? "primary" : "secondary"]}`}>
      {children}
    </button>
  );
}

/** A link that looks like a small pill, for actions such as Review. */
export function ActionLink({ href, children }: Readonly<{ href: string; children: ReactNode }>) {
  return (
    <Link
      href={href}
      className="inline-flex h-9 items-center rounded-full border border-line-strong px-4 text-sm font-medium text-ink no-underline transition hover:border-ink"
    >
      {children}
    </Link>
  );
}
