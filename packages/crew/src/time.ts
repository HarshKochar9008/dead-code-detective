import { setTimeout as sleep } from "node:timers/promises";

/** Waits on the real clock. An abort ends the wait early, without an error. */
export async function realDelay(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await sleep(ms, undefined, signal ? { signal } : {});
  } catch (error) {
    if (!signal?.aborted) throw error;
  }
}
