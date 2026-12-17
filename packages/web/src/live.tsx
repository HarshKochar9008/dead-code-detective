import { type ReactNode, createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

/** Live: the event stream is open. Polling: it is not, so the page asks again every few seconds. */
export type Connection = "connecting" | "live" | "polling";

interface Live {
  /** Goes up when what is shown may have changed. */
  tick: number;
  connection: Connection;
}

const LiveContext = createContext<Live>({ tick: 0, connection: "connecting" });

/** At most one refetch a second, however many events come in. */
const MIN_GAP_MS = 1_000;
const POLL_MS = 5_000;
/** A crew that is killed sends no event, so the page also asks now and then while the stream is open. */
const LIVE_CHECK_MS = 15_000;
const REOPEN_MS = 30_000;

function useThrottled(action: () => void, gapMs: number): () => void {
  const state = useRef<{ last: number; timer: ReturnType<typeof setTimeout> | undefined }>({ last: 0, timer: undefined });
  useEffect(() => () => clearTimeout(state.current.timer), []);
  return useCallback(() => {
    const own = state.current;
    if (own.timer !== undefined) return;
    own.timer = setTimeout(
      () => {
        own.timer = undefined;
        own.last = Date.now();
        action();
      },
      Math.max(0, own.last + gapMs - Date.now()),
    );
  }, [action, gapMs]);
}

function useEventStream(after: number | undefined, onEvent: () => void, setConnection: (connection: Connection) => void): void {
  useEffect(() => {
    if (after === undefined) return;
    if (typeof EventSource === "undefined") {
      setConnection("polling");
      return;
    }
    let last = after;
    let source: EventSource | undefined;
    let reopen: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      source = new EventSource(`/api/events/stream?after=${last}`);
      source.onopen = () => setConnection("live");
      source.onmessage = ({ lastEventId }) => {
        last = Number(lastEventId) || last;
        onEvent();
      };
      // The browser connects again by itself, unless the answer was not a stream at all.
      source.onerror = () => {
        setConnection("polling");
        if (source?.readyState === EventSource.CLOSED) reopen = setTimeout(open, REOPEN_MS);
      };
    };
    open();
    return () => {
      clearTimeout(reopen);
      source?.close();
    };
  }, [after, onEvent, setConnection]);
}

/** Keeps what the page shows up to date: from the event stream while it works, and by asking again when it does not. */
export function LiveProvider({ after, children }: Readonly<{ after: number | undefined; children: ReactNode }>) {
  const [tick, setTick] = useState(0);
  const [connection, setConnection] = useState<Connection>("connecting");
  const bump = useThrottled(
    useCallback(() => setTick((value) => value + 1), []),
    MIN_GAP_MS,
  );
  useEventStream(after, bump, setConnection);
  useEffect(() => {
    const timer = setInterval(bump, connection === "live" ? LIVE_CHECK_MS : POLL_MS);
    return () => clearInterval(timer);
  }, [bump, connection]);
  return <LiveContext value={{ tick, connection }}>{children}</LiveContext>;
}

export function useConnection(): Connection {
  return useContext(LiveContext).connection;
}

export interface Resource<Data> {
  data: Data | undefined;
  /** The last attempt's error. Data from before stays, and is then out of date. */
  error: unknown;
  loadedAt: Date | undefined;
  reload: () => void;
}

interface Loaded<Data> {
  key: string;
  data?: Data;
  error?: unknown;
  loadedAt?: Date;
}

/** Loads again whenever something may have changed. A new key starts from nothing; an error keeps the old data. */
export function useResource<Data>(load: () => Promise<Data>, key: string): Resource<Data> {
  const { tick } = useContext(LiveContext);
  const [asked, setAsked] = useState(0);
  const [state, setState] = useState<Loaded<Data>>({ key });
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let isCurrent = true;
    loader.current().then(
      (data) => isCurrent && setState({ key, data, loadedAt: new Date() }),
      (error: unknown) => isCurrent && setState((old) => ({ ...(old.key === key ? old : { key }), error })),
    );
    return () => {
      isCurrent = false;
    };
  }, [key, tick, asked]);
  const own = state.key === key ? state : { key };
  const reload = useCallback(() => setAsked((value) => value + 1), []);
  return { data: own.data, error: own.error, loadedAt: own.loadedAt, reload };
}
