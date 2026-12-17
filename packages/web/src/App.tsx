import type { Status } from "@dcd/contracts/browser";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "./api.ts";
import { type Connection, LiveProvider, useConnection, useResource } from "./live.tsx";
import { type Route, parseRoute, reportHref, usePath } from "./route.ts";
import { CommandCentre } from "./screens/CommandCentre.tsx";
import { FindingDetails } from "./screens/FindingDetails.tsx";
import { MorningReport } from "./screens/MorningReport.tsx";
import { StatusContext } from "./status.ts";
import { Badge, Code, Link, Notice, type Tone } from "./ui.tsx";

function FakeLabel() {
  return (
    <p className="border-b border-warning bg-warning-soft px-6 py-1.5 text-center text-sm font-medium text-warning-ink">
      Fake data. This is a run with fakes, and nothing on this page is real.
    </p>
  );
}

function CrewBanner({ status }: Readonly<{ status: Status }>) {
  const command = status.fake ? "npm run crew -- --fakes" : "npm run crew";
  if (status.crew === "up") return null;
  const down = status.crew === "down";
  const waits = status.shift ? `, and shift ${status.shift.id} waits for it` : "";
  const text = down ? `The crew is down${waits}. Nothing is being worked on. Start it again with` : "The crew has not run yet. Start it with";
  return (
    <div className="mx-auto max-w-7xl px-6 pt-6">
      <Notice tone={down ? "critical" : "info"} role={down ? "alert" : "status"}>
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

function Tab({ href, active, children }: Readonly<{ href: string; active: boolean; children: ReactNode }>) {
  const look = active ? "bg-ink text-white" : "text-muted hover:bg-paper hover:text-ink";
  return (
    <Link href={href} className={`rounded-md px-3 py-1.5 text-sm font-medium no-underline transition hover:no-underline ${look}`}>
      {children}
    </Link>
  );
}

function Header({ route, status }: Readonly<{ route: Route; status: Status | undefined }>) {
  const connection = CONNECTION[useConnection()];
  const shift = status?.shift ?? status?.latestShift;
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-sheet">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 gap-y-2 px-6 py-3">
        <Link href="/" className="flex items-center gap-2.5 text-ink no-underline hover:no-underline">
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-md bg-ink font-mono text-sm font-semibold text-white">
            DC
          </span>
          <span className="font-semibold tracking-tight">Dead Code Detective</span>
        </Link>
        <nav aria-label="Screens" className="flex gap-1">
          <Tab href="/" active={route.name === "centre"}>
            Command Centre
          </Tab>
          {shift ? (
            <Tab href={reportHref(shift.id)} active={route.name === "report"}>
              Morning Report
            </Tab>
          ) : (
            <span className="px-3 py-1.5 text-sm text-muted">Morning Report (no shift yet)</span>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-2">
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
        </div>
      </div>
    </header>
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

function Shell({ onLastEvent }: Readonly<{ onLastEvent: (seq: number) => void }>) {
  const status = useResource(api.status, "status");
  const route = parseRoute(usePath());
  const lastEvent = status.data?.lastEvent;
  useEffect(() => {
    if (lastEvent !== undefined) onLastEvent(lastEvent);
  }, [lastEvent, onLastEvent]);
  return (
    <StatusContext value={status}>
      {status.data?.fake && <FakeLabel />}
      <Header route={route} status={status.data} />
      {status.data && <CrewBanner status={status.data} />}
      <main className="mx-auto max-w-7xl px-6 py-8">
        <Screen route={route} />
      </main>
    </StatusContext>
  );
}

export function App(): ReactNode {
  const [after, setAfter] = useState<number | undefined>(undefined);
  // Only the first number counts: the stream follows on from there by itself.
  const [onLastEvent] = useState(() => (seq: number) => setAfter((old) => old ?? seq));
  return (
    <LiveProvider after={after}>
      <Shell onLastEvent={onLastEvent} />
    </LiveProvider>
  );
}
