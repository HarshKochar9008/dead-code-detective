import type { Status } from "@dcd/contracts/browser";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "./api.ts";
import { LiveProvider, useConnection, useResource } from "./live.tsx";
import { type Route, parseRoute, reportHref, usePath } from "./route.ts";
import { CommandCentre } from "./screens/CommandCentre.tsx";
import { FindingDetails } from "./screens/FindingDetails.tsx";
import { MorningReport } from "./screens/MorningReport.tsx";
import { StatusContext } from "./status.ts";
import { Code, Link } from "./ui.tsx";

function FakeLabel() {
  return (
    <p className="bg-accent px-6 py-2 text-center font-semibold text-white">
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
    <div role={down ? "alert" : "status"} className="border-b border-accent bg-tint px-6 py-3">
      {text} <Code>{command}</Code>
      {down ? ". It goes on at the step that was running." : "."}
    </div>
  );
}

const CONNECTION_WORDS = {
  connecting: "Connecting",
  live: "Live",
  polling: "Updates every 5 s",
} as const;

function Header({ route, status }: Readonly<{ route: Route; status: Status | undefined }>) {
  const connection = useConnection();
  const shift = status?.shift ?? status?.latestShift;
  const tab = (active: boolean) => `border-b-2 py-5 ${active ? "border-accent" : "border-transparent text-muted"}`;
  return (
    <header className="flex flex-wrap items-center gap-x-10 gap-y-2 border-b border-ink px-6">
      <Link href="/" className="py-5 font-semibold no-underline">
        Dead Code Detective
      </Link>
      <nav aria-label="Screens" className="flex gap-8">
        <Link href="/" className={tab(route.name === "centre")}>
          Command Centre
        </Link>
        {shift ? (
          <Link href={reportHref(shift.id)} className={tab(route.name === "report")}>
            Morning Report
          </Link>
        ) : (
          <span className={tab(false)}>Morning Report (no shift yet)</span>
        )}
      </nav>
      <p className="ml-auto font-mono text-sm text-muted" aria-live="polite">
        {CONNECTION_WORDS[connection]}
      </p>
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
      <main className="mx-auto max-w-6xl px-6 py-10">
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
