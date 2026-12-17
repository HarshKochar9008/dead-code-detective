import type { ActivityEvent, Interruption, Night, Shift } from "@dcd/contracts";
import type { Store } from "@dcd/store";
import { CREW_GAP, CREW_STARTED, CREW_STOPPED, IDLE, JOB_FAILED, SHIFT_RESUMED, STEP_FINISHED, STEP_PARKED, STEP_STARTED, stepOf } from "./step-log.ts";

type Times = Pick<Night, "until" | "runningMs" | "busyMs" | "idleMs" | "downMs" | "longestStretchMs" | "interruptions">;

/** A stretch of time, in milliseconds since 1970. */
interface Span {
  from: number;
  to: number;
}

const NEXT_STATES: readonly string[] = [STEP_STARTED, IDLE, SHIFT_RESUMED];
const STEP_ENDS: readonly string[] = [STEP_STARTED, STEP_FINISHED, STEP_PARKED, JOB_FAILED, CREW_STARTED];
const LENGTHS: Partial<Record<string, RegExp>> = { [SHIFT_RESUMED]: /\(downtimeMs (\d+)\)/, [CREW_GAP]: /\(gapMs (\d+)\)/ };

const timeOf = ({ ts }: ActivityEvent): number => Date.parse(ts);
const iso = (ms: number): string => new Date(ms).toISOString();
const sum = (numbers: number[]): number => numbers.reduce((total, each) => total + each, 0);

function overlap(a: Span, b: Span): number {
  return Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
}

/** From the start of the shift to its end or, while it runs, to the last sign of life. */
function windowOf(store: Store, { startedAt, endedAt }: Shift, events: ActivityEvent[]): Span {
  const from = Date.parse(startedAt);
  if (endedAt !== null) return { from, to: Date.parse(endedAt) };
  const beat = store.lastHeartbeat();
  return { from, to: Math.max(from, beat === undefined ? from : Date.parse(beat), ...events.slice(-1).map(timeOf)) };
}

/** The steps as they follow each other. One that was killed ends when the crew is back, so it holds the downtime too. */
function stepSpans(events: ActivityEvent[], until: number): Span[] {
  const marks = events.filter(({ kind }) => STEP_ENDS.includes(kind));
  return marks.flatMap((event, i) => {
    const next = marks[i + 1];
    return event.kind === STEP_STARTED ? [{ from: timeOf(event), to: next ? timeOf(next) : until }] : [];
  });
}

function placeOf(event: ActivityEvent | undefined): Interruption["resumedAt"] {
  const step = event?.kind === STEP_STARTED ? stepOf(event) : undefined;
  return step === undefined ? null : { step, repo: event?.repo ?? null };
}

/** After a restart, what the crew did next. After a sleep, the step that the sleep fell into. */
function resumedAt(events: ActivityEvent[], i: number): Interruption["resumedAt"] {
  if (events[i]?.kind === CREW_GAP) return placeOf(events.slice(0, i).findLast(({ kind }) => STEP_ENDS.includes(kind)));
  return placeOf(events.slice(i + 1).find(({ kind }) => NEXT_STATES.includes(kind)));
}

function causeOf(events: ActivityEvent[], i: number): Interruption["cause"] {
  if (events[i]?.kind === CREW_GAP) return "slept";
  const before = events.slice(0, i).findLast(({ kind }) => kind === CREW_STOPPED || kind === SHIFT_RESUMED);
  return before?.kind === CREW_STOPPED ? "stopped" : "killed";
}

function interruptionsIn(events: ActivityEvent[], window: Span): Interruption[] {
  return events.flatMap((event, i) => {
    const length = LENGTHS[event.kind]?.exec(event.message)?.[1];
    const end = timeOf(event);
    const start = end - Number(length);
    if (length === undefined || end <= window.from || start >= window.to) return [];
    const from = Math.max(start, window.from);
    const to = Math.min(end, window.to);
    return [{ cause: causeOf(events, i), from: iso(from), to: iso(to), ms: to - from, resumedAt: resumedAt(events, i) }];
  });
}

function longestStretch(window: Span, downs: Span[]): number {
  let from = window.from;
  let longest = 0;
  for (const down of downs) {
    longest = Math.max(longest, down.from - from);
    from = down.to;
  }
  return Math.max(longest, window.to - from);
}

/**
 * Works out from a shift's events how long the crew ran, worked and was down. A downtime begins at the last heartbeat,
 * which can be 15 seconds before the kill, so the time inside steps is never made longer than it was.
 */
export function nightTimes(store: Store, shift: Shift, events: ActivityEvent[]): Times {
  const window = windowOf(store, shift, events);
  const interruptions = interruptionsIn(events, window);
  const downs = interruptions.map(({ from, to }) => ({ from: Date.parse(from), to: Date.parse(to) }));
  const downMs = sum(interruptions.map(({ ms }) => ms));
  const runningMs = Math.max(0, window.to - window.from - downMs);
  const steps = stepSpans(events, window.to).map(({ from, to }) => ({
    from: Math.max(from, window.from),
    to: Math.min(to, window.to),
  }));
  const busyMs = sum(steps.map((step) => overlap(step, window) - sum(downs.map((down) => overlap(step, down)))));
  return {
    until: iso(window.to),
    runningMs,
    busyMs,
    idleMs: Math.max(0, runningMs - busyMs),
    downMs,
    longestStretchMs: longestStretch(window, downs),
    interruptions,
  };
}
