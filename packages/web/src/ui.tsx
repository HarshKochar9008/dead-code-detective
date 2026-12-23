import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  ExternalLink,
  FileText,
  LayoutDashboard,
  Link2,
  type LucideIcon,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Sunrise,
  Volume2,
  X,
} from "lucide-react";
import type { Agent, Confidence } from "@dcd/contracts/browser";
import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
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

/** The icons of the dashboard, by what they mean here. All come from Lucide, one minimal outline set. */
const ICONS = {
  centre: LayoutDashboard,
  report: Sunrise,
  setup: ShieldCheck,
  integrations: Link2,
  arrow: ArrowRight,
  check: Check,
  alert: CircleAlert,
  play: Play,
  chevron: ChevronDown,
  external: ExternalLink,
  mic: Mic,
  file: FileText,
  sound: Volume2,
  stop: Square,
  pause: Pause,
  close: X,
  copy: Copy,
  refresh: RefreshCw,
  send: Send,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** The one set of line icons: drawn in the text colour, 16px beside words and 20px on their own. */
export function Icon({ name, size = 16, className = "" }: Readonly<{ name: IconName; size?: 16 | 20; className?: string }>) {
  const Glyph = ICONS[name];
  return (
    <Glyph aria-hidden="true" size={size} strokeWidth={1.75} className={`shrink-0 ${className}`} />
  );
}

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
      <Icon name="external" className="ml-1 inline align-[-2px]" />
    </a>
  );
}

export type Tone = "neutral" | "info" | "success" | "warning" | "critical";

const DOT_TONES: Record<Tone, string> = {
  neutral: "bg-muted",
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

const BADGE_FILLS: Record<Tone, string> = {
  neutral: "bg-soft text-ink",
  info: "bg-soft text-ink",
  success: "bg-success-soft text-success-ink",
  warning: "bg-brand text-on-brand",
  critical: "bg-critical-soft text-critical-ink",
};

/** A small tag, tinted by its tone. The words say it all, so it has no dot. */
export function Badge({ tone = "neutral", children }: Readonly<{ tone?: Tone; children: ReactNode }>) {
  return (
    <span className={`tag ${BADGE_FILLS[tone]}`}>
      {children}
    </span>
  );
}

const LEVELS: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };
const LABELS: Record<Confidence, string> = { high: "High", medium: "Medium", low: "Low" };

/** Three bars, as many filled as the level, with the level in words. */
function Bars({ level }: Readonly<{ level: number }>) {
  return (
    <svg aria-hidden="true" viewBox="0 0 18 16" width="18" height="16" className="shrink-0 fill-current">
      {[1, 2, 3].map((step) => (
        <rect key={step} x={(step - 1) * 7} y={16 - [6, 11, 16][step - 1]!} width="4" height={[6, 11, 16][step - 1]} opacity={step <= level ? 1 : 0.25} />
      ))}
    </svg>
  );
}

/** How sure the crew is that the code is dead. */
export function ConfidenceMark({ confidence, compact = false }: Readonly<{ confidence: Confidence | null; compact?: boolean }>) {
  if (confidence === null) return <span className="text-sm text-muted">No confidence</span>;
  // In a list, the words sit on two short lines so that the row stays narrow.
  return (
    <span className="inline-flex items-center gap-2 text-sm">
      <Bars level={LEVELS[confidence]} />
      <span className={compact ? "whitespace-nowrap" : ""}>
        {LABELS[confidence]} confidence
      </span>
    </span>
  );
}

export function Code({ children }: Readonly<{ children: ReactNode }>) {
  return <code className="rounded-[4px] bg-soft px-1.5 py-0.5 font-mono text-[0.85em]">{children}</code>;
}

const NOTICE_TONES = {
  warning: "border-brand bg-brand-soft text-ink",
  critical: "border-critical bg-critical-soft text-ink",
  info: "border-line bg-sheet text-ink",
} as const;

/** A message on a soft fill. Its role is set by whoever uses it. */
export function Notice({ tone, role, children }: Readonly<{ tone: keyof typeof NOTICE_TONES; role?: "alert" | "status"; children: ReactNode }>) {
  return (
    <div role={role} className={`rounded-[10px] border-[1.5px] px-5 py-4 text-base ${NOTICE_TONES[tone]}`}>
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
      <p role="status" className="text-xs text-muted">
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
  id,
}: Readonly<{ title: ReactNode; children: ReactNode; className?: string; count?: number; note?: ReactNode; action?: ReactNode; id?: string }>) {
  return (
    <section id={id} className={`${id ? "scroll-mt-6" : ""} ${className}`.trim()}>
      <header className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2>
          {title}
          {count !== undefined && <span className="sr-only">: {count}</span>}
        </h2>
        {(count !== undefined || note) && (
          <p aria-hidden={note ? undefined : true} className="text-base text-muted">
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
    <dl className="text-base">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 border-b border-line py-2.5">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 text-right font-semibold [overflow-wrap:anywhere]">{value}</dd>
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

/** A budget with room left is drawn in ink; amber and red say it runs out. */
const METER_FILLS: Record<Tone, string> = {
  neutral: "bg-ink",
  info: "bg-ink",
  success: "bg-success",
  warning: "bg-ink",
  critical: "bg-critical",
};

/** How much of a budget is spent: the words say it, the bar repeats it. Amber from 75% spent, red from 95%. */
export function Meter({ label, used, cap, unit }: Readonly<{ label: string; used: number; cap: number; unit: string }>) {
  const spent = percent(used, cap);
  const left = Math.max(0, cap - used);
  let tone: Tone = "neutral";
  if (cap > 0 && spent >= 95) tone = "critical";
  else if (cap > 0 && spent >= 75) tone = "warning";
  let note = `${left} ${unit} left.`;
  if (cap <= 0) note = "No budget.";
  else if (left === 0) note = "Used up. The rest waits for the next shift.";
  return (
    <div>
      <p className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{label}</span>
        <span className="font-semibold tabular-nums">{cap > 0 ? `${used} of ${cap} used` : "No budget"}</span>
      </p>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={used}
        aria-valuetext={`${used} of ${cap} ${unit} used`}
        className="mt-1.5 h-3.5 overflow-hidden rounded-[3px] border-[1.5px] border-ink bg-sheet p-0.5"
      >
        <span className={`block h-full rounded-[1px] ${METER_FILLS[tone]}`} style={{ width: `${spent}%` }} />
      </div>
      <p className={`mt-1.5 text-sm ${tone === "critical" ? "font-semibold text-critical-ink" : "text-muted"}`}>{note}</p>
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
  // Solid amber is kept for what waits for a person, so the verdict itself is a plain tag.
  return (
    <Badge tone={tone === "warning" ? "neutral" : tone}>
      {words}
    </Badge>
  );
}

export interface Stage {
  label: string;
  value: number;
  /** One line under the number. Left out where the label says enough. */
  help?: ReactNode;
  tone: Tone;
  /** Draws the eye: the one stage that asks for a person. */
  urgent?: boolean;
  action?: ReactNode;
}

/** An arrow from one stage to the next, in the card's own text colour. */
function Onward() {
  return <Icon name="arrow" className="opacity-60" />;
}

/**
 * The same five steps on every screen, left to right in one joined row of white cards: flagged, in use, may be unused,
 * needs you, pull requests. The one stage that asks for a person is filled amber.
 */
export function Stages({ stages, label, note }: Readonly<{ stages: Stage[]; label: string; note?: ReactNode }>) {
  return (
    <section aria-label={label}>
      <ol className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line lg:grid-cols-5">
        {stages.map((stage) => (
          <li key={stage.label} className={`group flex flex-col px-4 pt-4 pb-5 last:odd:col-span-2 lg:last:odd:col-span-1 ${stage.urgent ? "bg-brand text-on-brand" : "bg-sheet"}`}>
            <p className="flex items-center justify-between gap-2 text-base font-bold">
              {stage.label}
              <span className="group-last:hidden">
                <Onward />
              </span>
            </p>
            <p className="mt-1 text-stat font-extrabold tracking-tight tabular-nums">{stage.value}</p>
            {stage.help && <p className={`mt-2 text-sm leading-snug ${stage.urgent ? "" : "text-muted"}`}>{stage.help}</p>}
            {stage.action && <div className="mt-auto pt-4">{stage.action}</div>}
          </li>
        ))}
      </ol>
      {note && <div className="text-xs text-muted mt-3">{note}</div>}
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
export function Place({ symbols, path, repo, withRepo = true }: Readonly<{ symbols: string[]; path: string | null; repo: string; withRepo?: boolean }>) {
  const file = path ?? "";
  const names = symbols.filter((symbol) => symbol !== "" && symbol !== file && symbol !== fileName(file));
  const title = names.length > 0 ? names.join(", ") : fileName(file) || shortRepo(repo);
  const where = names.length > 0 ? file : file.slice(0, Math.max(0, file.length - fileName(file).length)).replace(/\/$/, "");
  return (
    <span className="block min-w-0">
      <strong className="block truncate font-mono text-base font-semibold" title={title}>
        {title}
      </strong>
      <span className="block truncate text-sm text-muted" title={`${file} in ${repo}`}>
        {where && <span className="font-mono">{where}</span>}
        {withRepo && (
          <>
            {where ? " · " : ""}
            {shortRepo(repo)}
          </>
        )}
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
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 px-4 py-3">
      {place}
      <span className="flex items-center gap-5">
        {marks && <span className="hidden items-center gap-5 sm:flex">{marks}</span>}
        {action}
      </span>
      {children && <div className="col-span-2 min-w-0 text-sm">{children}</div>}
    </li>
  );
}

/** Rows split by hairlines. */
export function Rows({ children, label }: Readonly<{ children: ReactNode; label?: string }>) {
  return (
    <ul aria-label={label} className="card divide-y divide-line">
      {children}
    </ul>
  );
}

const MORE = "btn border-line text-base";

function Chevron({ open = false }: Readonly<{ open?: boolean }>) {
  return <Icon name="chevron" className={`transition-transform ${open ? "rotate-180" : ""}`} />;
}

/** The one way to show more of a list that the page loads or holds. */
export function More({ children, onClick, open = false }: Readonly<{ children: ReactNode; onClick: () => void; open?: boolean }>) {
  return (
    <button type="button" onClick={onClick} aria-expanded={open || undefined} className={`${MORE} mt-3 self-start`}>
      {children}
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
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)} className="pill">
          {option.label}
        </button>
      ))}
    </div>
  );
}

const BUTTON_LOOKS = {
  primary: "btn btn-main",
  secondary: "btn",
} as const;

export function Button({
  children,
  onClick,
  disabled = false,
  primary = false,
  wide = false,
  type = "button",
}: Readonly<{
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  primary?: boolean;
  /** As wide as its box. */
  wide?: boolean;
  type?: "button" | "submit";
}>) {
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`${BUTTON_LOOKS[primary ? "primary" : "secondary"]} ${wide ? "w-full" : ""}`}>
      {children}
    </button>
  );
}

/** A link that looks like a small pill, for actions such as Review. */
export function ActionLink({ href, children, main = false }: Readonly<{ href: string; children: ReactNode; main?: boolean }>) {
  return (
    <Link href={href} className={main ? "btn btn-main" : "btn"}>
      {children}
    </Link>
  );
}

/** A short note, just below Live and the theme switch, that something worked. It goes after three seconds, and comes back for each new outcome. */
export function Toast({ outcome, text }: Readonly<{ outcome: object | undefined; text: string }>) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!outcome) return undefined;
    setShown(true);
    const timer = setTimeout(() => setShown(false), 3000);
    return () => clearTimeout(timer);
  }, [outcome]);
  if (!shown) return null;
  return (
    <div
      role="status"
      className="fixed top-[76px] right-4 z-50 flex items-center gap-2 rounded-[10px] border-[1.5px] border-success-ink bg-success-soft px-4 py-3 text-sm font-semibold text-success-ink shadow-lg sm:right-8 [animation:toast-in_200ms_ease-out] motion-reduce:[animation:none]"
    >
      <Icon name="check" />
      {text}
    </div>
  );
}
