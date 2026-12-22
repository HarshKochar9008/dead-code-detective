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
import { Badge, Code, Link, Notice, type Tone } from "./ui.tsx";

function FakeLabel() {
  return (
    <p className="bg-warning-soft px-6 py-1.5 text-center text-sm text-warning-ink">
      Fake data. This is a run with fakes, and nothing on this page is real.
    </p>
  );
}

function CrewBanner({ status }: Readonly<{ status: Status }>) {
  const command = status.fake ? "npm run crew -- --fakes" : "npm run crew";
  if (status.crew === "up") return null;
  const down = status.crew === "down";
  const waits = status.shift
    ? `, and shift ${status.shift.id} waits for it`
    : "";
  const text = down
    ? `The crew is down${waits}. Nothing is being worked on. Start it again with`
    : "The crew has not run yet. Start it with";
  return (
    <div className="mb-8">
      <Notice
        tone={down ? "critical" : "info"}
        role={down ? "alert" : "status"}
      >
        {text} <Code>{command}</Code>
        {down ? ". It goes on at the step that was running." : "."}
      </Notice>
    </div>
  );
}

const CONNECTION: Record<Connection, { words: string; tone: Tone }> = {
  connecting: { words: "Connecting", tone: "neutral" },
  live: { words: "Live", tone: "success" },
  polling: { words: "Updates every 5 s", tone: "warning" },
};

const CREW: Record<Status["crew"], { words: string; tone: Tone }> = {
  up: { words: "Crew up", tone: "success" },
  down: { words: "Crew down", tone: "critical" },
  "never-started": { words: "Crew not started", tone: "neutral" },
};

/** Where the screen sits, as a trail of names. The page's own heading says what it is about. */
function Crumbs({ route }: Readonly<{ route: Route }>) {
  const here: Record<Route["name"], string | undefined> = {
    centre: undefined,
    report: "Morning Report",
    finding: route.name === "finding" ? route.repo.slice(route.repo.indexOf("/") + 1) : undefined,
    missing: "Not found",
  };
  const last = here[route.name];
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
      {last === undefined ? (
        <span className="font-medium">Command Centre</span>
      ) : (
        <>
          <Link href="/" className="text-muted no-underline hover:text-ink">
            Command Centre
          </Link>
          <span aria-hidden="true" className="text-line-strong">
            /
          </span>
          <span className="truncate font-medium">{last}</span>
        </>
      )}
    </nav>
  );
}

/** Plain line icons, drawn in the text colour. */
function Icon({ name }: Readonly<{ name: "home" | "report" }>) {
  const paths = {
    home: "M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z",
    report:
      "M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20zM14 3.5V8h4M10 12.5h5M10 16h5",
  };
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-5 fill-none stroke-current stroke-[1.7]"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

const RAIL_ITEM =
  "grid size-11 place-items-center rounded-full no-underline transition";

function RailLink({
  href,
  active,
  icon,
  children,
}: Readonly<{
  href: string;
  active: boolean;
  icon: "home" | "report";
  children: string;
}>) {
  return (
    <Link
      href={href}
      title={children}
      className={`${RAIL_ITEM} ${active ? "bg-soft text-ink" : "text-muted hover:bg-soft hover:text-ink"}`}
    >
      <Icon name={icon} />
      <span className="sr-only">{children}</span>
    </Link>
  );
}

function Rail({
  route,
  status,
  onLeave,
  onBlur,
}: Readonly<{
  route: Route;
  status: Status | undefined;
  onLeave: () => void;
  onBlur: () => void;
}>) {
  const shift = status?.shift ?? status?.latestShift;
  return (
    <nav
      aria-label="Screens"
      className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3 md:sticky md:top-0 md:h-dvh md:w-24 md:flex-col md:gap-4 md:border-r md:border-b-0 md:px-0 md:py-7"
    >
      <ShotMark onLeave={onLeave} onBlur={onBlur} />
      <RailLink href="/" active={route.name === "centre"} icon="home">
        Command Centre
      </RailLink>
      {shift ? (
        <RailLink
          href={reportHref(shift.id)}
          active={route.name === "report"}
          icon="report"
        >
          Morning Report
        </RailLink>
      ) : (
        <span
          title="Morning Report (no shift yet)"
          className={`${RAIL_ITEM} text-line-strong`}
        >
          <Icon name="report" />
          <span className="sr-only">Morning Report (no shift yet)</span>
        </span>
      )}
    </nav>
  );
}

function TopBar({
  route,
  status,
}: Readonly<{ route: Route; status: Status | undefined }>) {
  const connection = CONNECTION[useConnection()];
  return (
    <div className="mb-8 flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line pb-4">
      <Crumbs route={route} />
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {status && (
          <Badge tone={CREW[status.crew].tone} dot>
            {CREW[status.crew].words}
          </Badge>
        )}
        <p aria-live="polite">
          <Badge tone={connection.tone} dot>
            {connection.words}
          </Badge>
        </p>
        <ThemeToggle />
      </div>
    </div>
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
    default:
      return (
        <>
          <h1>There is no such screen</h1>
          <p className="mt-4">
            Go to the <Link href="/">Command Centre</Link>.
          </p>
        </>
      );
  }
}

function Shell({
  onLastEvent,
  onHome,
}: Readonly<{ onLastEvent: (seq: number) => void; onHome: () => void }>) {
  const status = useResource(api.status, "status");
  const [leaving, setLeaving] = useState(false);
  const route = parseRoute(usePath());
  const lastEvent = status.data?.lastEvent;
  useEffect(() => {
    if (lastEvent !== undefined) onLastEvent(lastEvent);
  }, [lastEvent, onLastEvent]);
  return (
    <StatusContext value={status}>
      <div className={leaving ? "page-out" : ""}>
        {status.data?.fake && <FakeLabel />}
        <div className="md:flex">
          <Rail
            route={route}
            status={status.data}
            onLeave={onHome}
            onBlur={() => setLeaving(true)}
          />
          <main className="mx-auto w-full max-w-7xl min-w-0 px-4 py-6 sm:px-6 md:px-12 md:py-7">
            <TopBar route={route} status={status.data} />
            {status.data && <CrewBanner status={status.data} />}
            <Screen route={route} />
          </main>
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
