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
export function Link({ href, children, className }: Readonly<{ href: string; children: ReactNode; className?: string }>) {
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  };
  return (
    <a href={href} onClick={follow} className={className}>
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

const BADGE_TONES: Record<Tone, string> = {
  neutral: "border-line bg-paper text-muted",
  info: "border-tint bg-tint text-accent-strong",
  success: "border-success-soft bg-success-soft text-success-ink",
  warning: "border-warning-soft bg-warning-soft text-warning-ink",
  critical: "border-critical-soft bg-critical-soft text-critical-ink",
};

const DOT_TONES: Record<Tone, string> = {
  neutral: "bg-line-strong",
  info: "bg-accent",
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

export function Badge({ tone = "neutral", dot = false, children }: Readonly<{ tone?: Tone; dot?: boolean; children: ReactNode }>) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${BADGE_TONES[tone]}`}>
      {dot && <Dot tone={tone} />}
      {children}
    </span>
  );
}

const CONFIDENCE_TONES: Record<Confidence, Tone> = { high: "success", medium: "warning", low: "critical" };
const LABELS: Record<Confidence, string> = { high: "High", medium: "Medium", low: "Low" };

/** How sure the crew is that the code is dead, in words and a colour that repeats them. */
export function ConfidenceMark({ confidence, compact = false }: Readonly<{ confidence: Confidence | null; compact?: boolean }>) {
  if (confidence === null) return <Badge>No confidence</Badge>;
  // In a list, the word "confidence" is left to screen readers so that the row stays on one line.
  const noun = compact ? <span className="sr-only"> confidence</span> : " confidence";
  return (
    <Badge tone={CONFIDENCE_TONES[confidence]} dot>
      <span>
        {LABELS[confidence]}
        {noun}
      </span>
    </Badge>
  );
}

export function Code({ children }: Readonly<{ children: ReactNode }>) {
  return <code className="rounded-sm bg-paper px-1 py-px font-mono text-[0.85em]">{children}</code>;
}

const NOTICE_TONES = {
  warning: "border-warning bg-warning-soft text-warning-ink",
  critical: "border-critical bg-critical-soft text-critical-ink",
  info: "border-accent bg-tint text-ink",
} as const;

/** A message with a coloured edge. Its role is set by whoever uses it. */
export function Notice({ tone, role, children }: Readonly<{ tone: keyof typeof NOTICE_TONES; role?: "alert" | "status"; children: ReactNode }>) {
  return (
    <div role={role} className={`rounded-md border border-l-4 px-4 py-3 text-sm ${NOTICE_TONES[tone]}`}>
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
      <p role="status" className="flex items-center gap-2 text-sm text-muted">
        <Dot tone="info" pulse />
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

/** A card with a heading, an optional count and an optional action at the right. */
export function Section({
  title,
  children,
  className = "",
  count,
  action,
  tone,
}: Readonly<{ title: ReactNode; children: ReactNode; className?: string; count?: number; action?: ReactNode; tone?: Tone }>) {
  return (
    <section className={`card p-5 ${className}`}>
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2">
          {tone && <Dot tone={tone} />}
          {title}
          {count !== undefined && (
            <Badge tone={count > 0 && tone ? tone : "neutral"}>
              <span className="sr-only">: </span>
              {count}
            </Badge>
          )}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** Rows of a label and a value. */
export function Facts({ rows }: Readonly<{ rows: [string, ReactNode][] }>) {
  return (
    <dl className="grid grid-cols-[minmax(7.5rem,auto)_1fr] text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="label border-b border-line py-2.5 pr-4 text-muted">{label}</dt>
          <dd className="border-b border-line py-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Written out in full, because Tailwind only makes the classes it can read in the source.
const METRIC_EDGES: Record<Tone, string> = {
  neutral: "border-t-line",
  info: "border-t-accent",
  success: "border-t-success",
  warning: "border-t-warning",
  critical: "border-t-critical",
};

const METRIC_NUMBERS: Record<Tone, string> = {
  neutral: "text-ink",
  info: "text-accent-strong",
  success: "text-success-ink",
  warning: "text-warning-ink",
  critical: "text-critical-ink",
};

/** A number that matters, with a coloured edge when it asks for attention. */
export function Metric({ value, label, tone = "neutral", hint }: Readonly<{ value: ReactNode; label: string; tone?: Tone; hint?: ReactNode }>) {
  return (
    <div className={`card border-t-[3px] p-4 transition-shadow hover:shadow-raised ${METRIC_EDGES[tone]}`}>
      <p className="label text-muted">{label}</p>
      <p className={`display mt-2 text-3xl ${METRIC_NUMBERS[tone]}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

const BUTTON =
  "inline-flex h-10 items-center justify-center gap-2 rounded-md border px-4 text-sm font-semibold whitespace-nowrap transition active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50";

const BUTTON_LOOKS = {
  primary: "border-accent bg-accent text-white enabled:hover:border-accent-strong enabled:hover:bg-accent-strong",
  secondary: "border-line-strong bg-sheet text-ink enabled:hover:border-ink",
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

/** A link that looks like a small secondary button, for actions such as Review. */
export function ActionLink({ href, children }: Readonly<{ href: string; children: ReactNode }>) {
  return (
    <Link
      href={href}
      className="inline-flex h-8 items-center rounded-md border border-line-strong bg-sheet px-3 text-sm font-semibold text-ink no-underline transition hover:border-accent hover:text-accent-strong hover:no-underline"
    >
      {children}
    </Link>
  );
}
