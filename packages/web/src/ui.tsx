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

const LEVELS: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };
const LABELS: Record<Confidence, string> = { high: "High", medium: "Medium", low: "Low" };

/** Filled squares for the level, with the level in words, so that the meaning never rests on the squares alone. */
export function ConfidenceMark({ confidence }: Readonly<{ confidence: Confidence | null }>) {
  if (confidence === null) return <span>No confidence</span>;
  const level = LEVELS[confidence];
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true" className="inline-flex gap-0.5">
        {[1, 2, 3].map((step) => (
          <span key={step} className={`size-2.5 border border-ink ${step <= level ? "bg-ink" : ""}`} />
        ))}
      </span>
      {LABELS[confidence]} confidence
    </span>
  );
}

export function Code({ children }: Readonly<{ children: ReactNode }>) {
  return <code className="font-mono text-[0.9em]">{children}</code>;
}

function Stale({ error, loadedAt }: Readonly<{ error: unknown; loadedAt: Date | undefined }>) {
  const since = loadedAt ? ` What you see is from ${clockOf(loadedAt.toISOString(), true)}.` : "";
  return (
    <p role="status" className="mb-4 border border-accent bg-tint px-3 py-2">
      Not up to date: {errorText(error)}
      {since}
    </p>
  );
}

/** A loading line, an error, or the data, with a warning when it could not be loaded again. */
export function Loaded<Data>({ resource, what, children }: Readonly<{ resource: Resource<Data>; what: string; children: (data: Data) => ReactNode }>) {
  const { data, error, loadedAt } = resource;
  if (data === undefined) {
    if (error !== undefined) {
      return (
        <p role="alert" className="border border-accent bg-tint px-3 py-2">
          Could not load {what}. {errorText(error)}
        </p>
      );
    }
    return (
      <p role="status" className="text-muted">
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

export function Section({ title, children, className = "" }: Readonly<{ title: ReactNode; children: ReactNode; className?: string }>) {
  return (
    <section className={`mt-10 ${className}`}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Rows of a label and a value, as in the mockups' evidence and repository tables. */
export function Facts({ rows }: Readonly<{ rows: [string, ReactNode][] }>) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,auto)_1fr]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="border-b border-line py-2 pr-4 text-muted">{label}</dt>
          <dd className="border-b border-line py-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const BUTTON = "rounded-sm border px-4 py-2 disabled:cursor-not-allowed disabled:opacity-60";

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
  const look = primary ? "border-accent bg-accent text-white" : "border-ink bg-sheet";
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`${BUTTON} ${look}`}>
      {children}
    </button>
  );
}
