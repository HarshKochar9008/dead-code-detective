import { realDelay } from "@dcd/crew";
import type { Store } from "@dcd/store";

const BATCH = 200;
/** How long a browser waits before it connects again. */
const RETRY_MS = 2_000;

export interface EventStreamOptions {
  store: Store;
  /** The number of the last event that the client has. */
  after: number;
  /** Removes secrets. */
  clean: (text: string) => string;
  /** Ends the stream. */
  signal: AbortSignal;
  /** The wait between two looks at the store. */
  pollMs?: number;
  /** The longest silence. */
  heartbeatMs?: number;
}

/** Server-sent events: what is stored after a number, and then each new event as the crew stores it. */
export async function* eventStream(options: EventStreamOptions): AsyncGenerator<string> {
  const { store, after, clean, signal, pollMs = 1_000, heartbeatMs = 15_000 } = options;
  // A number that this store has not reached comes from another store, whose events say nothing about this one's.
  let last = after > store.lastSeq() ? 0 : after;
  let quietMs = 0;
  yield `retry: ${RETRY_MS}\n\n`;
  while (!signal.aborted) {
    const batch = store.eventsAfter(last, BATCH);
    for (const { seq, event } of batch) {
      yield `id: ${seq}\ndata: ${clean(JSON.stringify(event))}\n\n`;
      last = seq;
    }
    if (batch.length > 0) quietMs = 0;
    if (batch.length === BATCH) continue;
    if (quietMs >= heartbeatMs) {
      yield ": heartbeat\n\n";
      quietMs = 0;
    }
    await realDelay(pollMs, signal);
    quietMs += pollMs;
  }
}
