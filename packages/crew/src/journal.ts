import type { ActivityEvent, Shift } from "@dcd/contracts";
import type { EventLog, Store } from "@dcd/store";

/** An event still without its time and shift. */
export interface Note extends Pick<ActivityEvent, "id" | "kind" | "message"> {
  agent?: ActivityEvent["agent"];
  repo?: string;
  ref?: string;
  threadId?: string;
  /** The shift whose log it belongs to, if that is not the newest one. */
  shiftId?: string;
}

export interface JournalOptions {
  store: Store;
  log: EventLog;
  now: () => Date;
  /** Marks every event and every shift of a crew that is not real. */
  label?: string | undefined;
  /** Told about each new event as it was stored, without secrets. */
  onEvent?: ((event: ActivityEvent) => void) | undefined;
}

/** Writes the crew's events. What happens between two shifts goes into the log of the one before. */
export class Journal {
  readonly #options: JournalOptions;

  constructor(options: JournalOptions) {
    this.#options = options;
  }

  now(): string {
    return this.#options.now().toISOString();
  }

  /** The newest shift, whether or not it has ended. */
  shift(): Shift | undefined {
    return this.#options.store.shifts().at(-1);
  }

  shiftId(): string {
    return this.shift()?.id ?? this.labelled("no-shift");
  }

  labelled(id: string): string {
    const { label } = this.#options;
    return label === undefined ? id : `${label}-${id}`;
  }

  /** Writes the event unless one with its id is there already. */
  write({ shiftId = this.shiftId(), agent = "system", message, ...note }: Note): void {
    const { store, log, label, onEvent } = this.#options;
    if (store.event(note.id)) return;
    const text = label === undefined ? message : `[${label}] ${message}`;
    log.emit({ ...note, shiftId, agent, message: text, ts: this.now() });
    const stored = store.event(note.id);
    if (stored) onEvent?.(stored);
  }
}
