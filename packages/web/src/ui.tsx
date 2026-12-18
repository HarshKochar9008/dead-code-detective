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

/** A figure with its name above and a short note beside it, set in a row of figures split by thin lines. */
export function Metric({ value, label, tone = "neutral", hint }: Readonly<{ value: ReactNode; label: string; tone?: Tone; hint?: ReactNode }>) {
  return (
    <div className="h-full py-1">
      <p className="text-[0.9375rem]">{label}</p>
      <p className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="display text-[2rem] leading-none">{value}</span>
        {hint && <span className={`text-sm ${TEXT_TONES[tone]}`}>{hint}</span>}
      </p>
    </div>
  );
}

/** A share from 0 to 1 as a whole percentage; nothing to share is 0. */
export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, part / whole)) * 100);
}

export interface Part {
  value: number;
  label: string;
  tone: Tone;
}

const BAR_TONES: Record<Tone, string> = {
  neutral: "bg-soft",
  info: "bg-ink",
  success: "bg-success",
  warning: "bg-warning",
  critical: "bg-critical",
};

/** One bar split into parts by size, with a key under it. The key carries the numbers; the bar only shows them. */
export function PartsBar({ parts, label }: Readonly<{ parts: Part[]; label: string }>) {
  const total = parts.reduce((sum, { value }) => sum + value, 0);
  return (
    <figure>
      <div aria-hidden="true" className="flex h-12 w-full gap-1 overflow-hidden rounded-lg bg-soft">
        {total > 0 &&
          parts
            .filter(({ value }) => value > 0)
            .map((part) => <span key={part.label} className={`h-full first:rounded-l-lg last:rounded-r-lg ${BAR_TONES[part.tone]}`} style={{ width: `${(part.value / total) * 100}%` }} />)}
      </div>
      <figcaption className="caption mt-3 flex flex-wrap gap-x-5 gap-y-1">
        <span className="sr-only">{label}: </span>
        {parts.map((part) => (
          <span key={part.label} className="inline-flex items-center gap-2">
            <span aria-hidden="true" className={`size-2.5 rounded-sm ${part.tone === "neutral" ? "bg-line-strong" : BAR_TONES[part.tone]}`} />
            <span>
              <span className="font-semibold text-ink">{part.value}</span> {part.label}
            </span>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}


export interface Cell {
  label: string;
  /** A share in whole percent, or null when there is nothing to share yet. */
  value: number | null;
}

const R = 50;
const D = 92;
const SIZE = 300;

function point(angle: number, radius: number): { x: number; y: number } {
  const turn = (angle * Math.PI) / 180;
  return { x: radius * Math.cos(turn), y: radius * Math.sin(turn) };
}

function hexagon(cx: number, cy: number): string {
  const corners = [0, 60, 120, 180, 240, 300].map((angle) => point(angle, R)).map(({ x, y }) => `${(cx + x).toFixed(1)},${(cy + y).toFixed(1)}`);
  return `M${corners.join("L")}Z`;
}

function blobTone(value: number | null): string {
  if (value === null) return "fill-line-strong";
  if (value >= 70) return "fill-success";
  if (value >= 40) return "fill-warning";
  return "fill-critical";
}

/** Where the cell at this place sits, from the top and then clockwise. */
function place(index: number): { x: number; y: number } {
  return point(-90 + index * 60, D);
}

const SPOKES = [-60, 0, 60, 120, 180, 240].map((angle) => ({ angle, ...point(angle, D * 1.05) }));

/**
 * Six shares in a ring of frosted hexagons over a blurred glow: green where a share is high, amber in the middle, red where it
 * is low. The numbers are a list, read in order; the drawing behind them repeats them.
 */
export function Honeycomb({ cells, label }: Readonly<{ cells: Cell[]; label: string }>) {
  const ring = cells.slice(0, 6).map((cell, index) => ({ ...cell, ...place(index) }));
  return (
    <figure className="relative mx-auto aspect-square w-full max-w-[21rem]">
      <svg aria-hidden="true" viewBox={`${-SIZE / 2} ${-SIZE / 2} ${SIZE} ${SIZE}`} className="absolute inset-0 size-full overflow-visible">
        <defs>
          <filter id="honeycomb-blur" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="15" />
          </filter>
        </defs>
        <g opacity="0.72" className="fill-soft stroke-soft" strokeWidth="12" strokeLinejoin="round">
          {ring.map((cell) => (
            <path key={cell.label} d={hexagon(cell.x, cell.y)} />
          ))}
        </g>
        <g filter="url(#honeycomb-blur)" opacity="0.8">
          <circle r="30" className="fill-warning" />
          {ring.map((cell) => (
            <circle key={cell.label} cx={cell.x * 0.72} cy={cell.y * 0.72} r={14 + (cell.value ?? 0) * 0.26} className={blobTone(cell.value)} />
          ))}
        </g>
        <g opacity="0.45" className="fill-soft stroke-soft" strokeWidth="12" strokeLinejoin="round">
          {ring.map((cell) => (
            <path key={cell.label} d={hexagon(cell.x, cell.y)} />
          ))}
        </g>
        <g className="stroke-sheet" strokeWidth="2.5">
          {SPOKES.map(({ angle, x, y }) => (
            <line key={angle} x1="0" y1="0" x2={x.toFixed(1)} y2={y.toFixed(1)} />
          ))}
        </g>
        <circle r="23" className="fill-sheet" />
        <g className="fill-none stroke-ink" strokeWidth="2.6" strokeLinecap="round">
          <circle cx="-3" cy="-3" r="8" />
          <path d="M3 3l7 7" />
        </g>
      </svg>
      <figcaption className="sr-only">{label}</figcaption>
      <ul className="absolute inset-0">
        {ring.map((cell) => (
          <li
            key={cell.label}
            className="absolute flex w-[28%] -translate-x-1/2 -translate-y-1/2 flex-col items-center text-center leading-tight"
            style={{ left: `${50 + (cell.x / SIZE) * 100}%`, top: `${50 + (cell.y / SIZE) * 100}%` }}
          >
            <span className="text-base font-semibold sm:text-lg">{cell.value === null ? "–" : `${cell.value}%`}</span>
            <span className="text-[0.6875rem] text-muted sm:text-xs">{cell.label}</span>
          </li>
        ))}
      </ul>
    </figure>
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
    <div role="group" aria-label={label} className="inline-flex rounded-full border border-line p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`rounded-full px-4 py-1.5 text-sm transition ${option.value === value ? "bg-ink text-on-ink" : "text-muted hover:text-ink"}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const BUTTON =
  "inline-flex h-10 items-center justify-center gap-2 rounded-full px-5 text-sm font-medium whitespace-nowrap transition active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40";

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
      className="inline-flex h-8 items-center rounded-full border border-line-strong px-3.5 text-sm font-medium text-ink no-underline transition hover:border-ink"
    >
      {children}
    </Link>
  );
}
