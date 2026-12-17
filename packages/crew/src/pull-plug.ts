import { isDeepStrictEqual } from "node:util";
import { duration } from "@dcd/contracts";
import { type Store, openStore } from "@dcd/store";
import { type LockOwner, lockOwner } from "./lock.ts";
import { CREW_STARTED, PLACE_KINDS, STEP_STARTED } from "./step-log.ts";
import { realDelay } from "./time.ts";

const POLL_MS = 50;
const GIVE_UP_MS = 10_000;

export interface PullPlugOptions {
  /** The wait between two looks at the stored events. */
  delay?: (ms: number) => Promise<void>;
  /** The clock for the longest total wait, in milliseconds. */
  now?: () => number;
}

/** What this crew's running step says about itself. A step that an earlier crew was killed in does not count. */
function runningStep(store: Store, { pid }: LockOwner): string | undefined {
  const place = store.lastEvent(PLACE_KINDS)?.event;
  // Between taking the folder and its first event, a new crew still has the old one's events as the newest.
  const hasBooted = store.lastEvent([CREW_STARTED])?.event.id.endsWith(`:${pid}`);
  return hasBooted && place?.kind === STEP_STARTED ? place.message : undefined;
}

/**
 * Kills the crew of this data folder with SIGKILL in the middle of a step, and says which. Between two steps it waits for
 * the next one to start, and refuses if none does in 10 seconds.
 */
export async function pullPlug(dataDir: string, options: PullPlugOptions = {}): Promise<string> {
  const { delay = realDelay, now = () => performance.now() } = options;
  const owner = lockOwner(dataDir);
  if (!owner) throw new Error(`No crew is running in ${dataDir}`);
  const store = openStore(dataDir);

  const killInStep = (): string | undefined => {
    if (!isDeepStrictEqual(lockOwner(dataDir), owner)) {
      throw new Error("The crew has ended in the meantime, so there was nothing to kill");
    }
    const step = runningStep(store, owner);
    if (step !== undefined) process.kill(owner.pid, "SIGKILL");
    return step;
  };

  try {
    const giveUpAt = now() + GIVE_UP_MS;
    for (;;) {
      // The crew cannot store the end of the step during a transaction, so the step still runs when the signal is sent.
      const step = store.transaction(killInStep);
      if (step !== undefined) return `Sent SIGKILL to process ${owner.pid} in this step: ${step}`;
      const left = giveUpAt - now();
      if (left <= 0) {
        throw new Error(`The crew is not in the middle of a step, and started none in ${duration(GIVE_UP_MS)}. Try again later`);
      }
      await delay(Math.min(POLL_MS, left));
    }
  } finally {
    store.close();
  }
}
