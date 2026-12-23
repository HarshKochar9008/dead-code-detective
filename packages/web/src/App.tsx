import type { Status } from "@dcd/contracts/browser";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "./api.ts";
import {
  type Connection,
  LiveProvider,
  useConnection,
  useResource,
} from "./live.tsx";
import { type Route, parseRoute, reportHref, usePath } from "./route.ts";
import { CommandCentre } from "./screens/CommandCentre.tsx";
import { FindingDetails } from "./screens/FindingDetails.tsx";
import { MorningReport } from "./screens/MorningReport.tsx";
import { StatusContext } from "./status.ts";
import { ShotMark } from "./shot.tsx";
import { ThemeToggle } from "./theme.tsx";
import { IntegrationsScreen } from "./screens/Integrations.tsx";
import { SetupScreen } from "./screens/Setup.tsx";
import { Dot, Icon, type IconName, Link, type Tone, shortRepo } from "./ui.tsx";

function FakeLabel() {
  return (
    <p className="bg-brand-soft px-6 py-1.5 text-center text-sm text-ink">
      Fake data. This is a run with fakes, and nothing on this page is real.
    </p>
  );
}

function CrewBanner({ status }: Readonly<{ status: Status }>) {
  const command = status.fake ? "npm run crew -- --fakes" : "npm run crew";
  if (status.crew === "up") return null;
  const down = status.crew === "down";
  const waits = status.shift ? `, and shift ${status.shift.id} waits for it` : "";
  const text = down
    ? `Nothing is being worked on${waits}. Start it again and it carries on at the step that was running:`
    : "The crew has not run yet. Start it with:";
  return (
    <div
      role={down ? "alert" : "status"}
      className={`flex flex-wrap items-center gap-x-6 gap-y-4 rounded-[10px] border-[1.5px] px-5 py-4 ${down ? "border-critical bg-critical-soft" : "border-line bg-sheet"}`}
    >
      <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-1">
        <h2>{down ? "The crew is down" : "The crew has not started"}</h2>
        <p>{text}</p>
      </div>
      <code className="rounded-[4px] bg-sheet px-4 py-3 font-mono text-base">{command}</code>
    </div>
  );
}

const CONNECTION: Record<Connection, { words: string; tone: Tone }> = {
  connecting: { words: "Connecting", tone: "neutral" },
  live: { words: "Live", tone: "success" },
  polling: { words: "Updates every 5 s", tone: "warning" },
};

const SCREEN_NAMES: Record<Route["name"], string> = {
  centre: "Command Centre",
  report: "Morning Report",
  finding: "Finding",
  setup: "Setup check",
  integrations: "Integrations",
  missing: "Not found",
};

/** Where the screen sits, as a trail of names. The page's own heading says what it is about. */
function Crumbs({ route }: Readonly<{ route: Route }>) {
  const last = route.name === "finding" ? shortRepo(route.repo) : SCREEN_NAMES[route.name];
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2.5 text-base sm:text-base">
      {route.name === "centre" ? (
        <span className="font-bold">Command Centre</span>
      ) : (
        <>
          <Link href="/">Command Centre</Link>
          <span aria-hidden="true" className="text-muted">
            /
          </span>
          <span className="truncate font-bold">{last}</span>
        </>
      )}
    </nav>
  );
}


const RAIL_ITEM =
  "flex min-h-16 flex-1 flex-col items-center justify-center gap-1.5 rounded-[10px] px-1 py-2 text-center text-xs leading-tight font-semibold no-underline md:flex-none";

function RailLink({ href, active, icon, children }: Readonly<{ href: string; active: boolean; icon: IconName; children: string }>) {
  return (
    <Link
      href={href}
      className={`${RAIL_ITEM} ${active ? "bg-sheet text-ink no-underline shadow-[inset_0_0_0_1px_var(--color-line)]" : "text-muted no-underline hover:bg-canvas hover:text-ink"}`}
    >
      <Icon name={icon} size={20} />
      <span aria-current={active ? "page" : undefined}>{children}</span>
    </Link>
  );
}

function Rail({ route, status, onLeave, onBlur }: Readonly<{ route: Route; status: Status | undefined; onLeave: () => void; onBlur: () => void }>) {
  const shift = status?.shift ?? status?.latestShift;
  return (
    <div className="shrink-0 border-b border-line bg-soft md:w-24 md:border-r md:border-b-0">
      <nav aria-label="Screens" className="flex items-stretch gap-1 px-1 py-1.5 md:sticky md:top-0 md:flex-col md:px-2 md:py-3.5">
        <div className="hidden justify-center pb-2 md:flex">
          <ShotMark onLeave={onLeave} onBlur={onBlur} />
        </div>
        <RailLink href="/" active={route.name === "centre"} icon="centre">
          Command Centre
        </RailLink>
        {shift ? (
          <RailLink href={reportHref(shift.id)} active={route.name === "report"} icon="report">
            Morning Report
          </RailLink>
        ) : (
          <span title="No shift yet, so no report" className={`${RAIL_ITEM} text-muted opacity-50`}>
            <Icon name="report" size={20} />
            Morning Report
          </span>
        )}
        <span aria-hidden="true" className="mx-3 my-2 hidden border-t border-line md:block" />
        <RailLink href="/setup" active={route.name === "setup"} icon="setup">
          Setup check
        </RailLink>
        <RailLink href="/integrations" active={route.name === "integrations"} icon="integrations">
          Integrations
        </RailLink>
      </nav>
    </div>
  );
}

function TopBar({ route }: Readonly<{ route: Route }>) {
  const connection = CONNECTION[useConnection()];
  return (
    <header className="flex min-h-16 flex-wrap items-center gap-x-6 gap-y-2 border-b border-line px-4 py-2.5 sm:px-8">
      <Crumbs route={route} />
      <div className="ml-auto flex items-center gap-4">
        <p aria-live="polite" className="flex items-center gap-2 text-base font-semibold">
          <Dot tone={connection.tone} pulse={connection.tone === "success"} />
          {connection.words}
        </p>
        <ThemeToggle />
      </div>
    </header>
  );
}

/** The footer of every screen: whether the crew is up, and the command that starts it. */
function CrewFooter({ status }: Readonly<{ status: Status | undefined }>) {
  const command = status?.fake ? "npm run crew -- --fakes" : "npm run crew";
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  const state: Record<Status["crew"], string> = { up: "The crew is up.", down: "The crew is down.", "never-started": "The crew has not started." };
  return (
    <footer className="mt-auto flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line px-4 py-3 sm:px-8">
      {status && <strong className="text-base">{state[status.crew]}</strong>}
      <span className="text-base text-muted">
        {status?.crew === "up" ? "To restart the crew, run" : "To start the crew, run"}{" "}
        <code className="rounded-[4px] bg-soft px-2 py-1 font-mono text-sm text-ink">{command}</code>
      </span>
      <button type="button" onClick={copy} className="btn border-line">
        <Icon name={copied ? "check" : "copy"} />
        {copied ? "Copied" : "Copy command"}
      </button>
    </footer>
  );
}

function Screen({ route }: Readonly<{ route: Route }>) {
  switch (route.name) {
    case "centre":
      return <CommandCentre />;
    case "finding":
      return <FindingDetails repo={route.repo} findingKey={route.key} />;
    case "report":
      return <MorningReport shiftId={route.shiftId} />;
    case "setup":
      return <SetupScreen />;
    case "integrations":
      return <IntegrationsScreen />;
    default:
      return (
        <>
          <h1 className="text-title font-extrabold">There is no such screen</h1>
          <p>
            Go to the <Link href="/">Command Centre</Link>.
          </p>
        </>
      );
  }
}

function Shell({ onLastEvent, onHome }: Readonly<{ onLastEvent: (seq: number) => void; onHome: () => void }>) {
  const status = useResource(api.status, "status");
  const [leaving, setLeaving] = useState(false);
  const route = parseRoute(usePath());
  const lastEvent = status.data?.lastEvent;
  useEffect(() => {
    if (lastEvent !== undefined) onLastEvent(lastEvent);
  }, [lastEvent, onLastEvent]);
  return (
    <StatusContext value={status}>
      <div className={`app min-h-dvh ${leaving ? "page-out" : ""}`}>
        {status.data?.fake && <FakeLabel />}
        <div className="md:flex md:min-h-dvh">
          <Rail route={route} status={status.data} onLeave={onHome} onBlur={() => setLeaving(true)} />
          <div className="flex min-w-0 flex-1 flex-col">
            <TopBar route={route} />
            <main className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-1 flex-col gap-6 px-4 pt-7 pb-12 sm:px-8">
              {status.data && <CrewBanner status={status.data} />}
              <Screen route={route} />
            </main>
            <CrewFooter status={status.data} />
          </div>
        </div>
      </div>
    </StatusContext>
  );
}

/** The dashboard. `onHome` opens the front door again; without it, the mark's shot only plays. */
export function App({
  onHome = () => undefined,
}: Readonly<{ onHome?: () => void }>): ReactNode {
  const [after, setAfter] = useState<number | undefined>(undefined);
  // Only the first number counts: the stream follows on from there by itself.
  const [onLastEvent] = useState(
    () => (seq: number) => setAfter((old) => old ?? seq),
  );
  return (
    <LiveProvider after={after}>
      <Shell onLastEvent={onLastEvent} onHome={onHome} />
    </LiveProvider>
  );
}
