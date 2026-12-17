import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ActivityEvent, Agent, ShiftId } from "@dcd/contracts";
import type { Store } from "./repo.ts";

export interface EventLog {
  emit(event: ActivityEvent): void;
}

interface LogFile {
  name: string;
  format(event: ActivityEvent): string;
  /** Whether a line read back from the file is the one for this event. */
  isFor(line: string, event: ActivityEvent): boolean;
}

const MIN_SECRET_LENGTH = 8;
const AGENT_WIDTH = Math.max(...Agent.options.map((agent) => agent.length));

function textLine({ ts, agent, repo, message }: ActivityEvent): string {
  const line = `${ts}  ${agent.padEnd(AGENT_WIDTH)} ${repo ?? "-"} ${message}`;
  // Control characters and the Unicode line separators.
  return line.replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");
}

function idOf(line: string): string | undefined {
  try {
    return ActivityEvent.safeParse(JSON.parse(line)).data?.id;
  } catch {
    return undefined;
  }
}

const LOG_FILES: LogFile[] = [
  { name: "log.jsonl", format: (event) => JSON.stringify(event), isFor: (line, event) => idOf(line) === event.id },
  { name: "log.txt", format: textLine, isFor: (line, event) => line === textLine(event) },
];

function makeShiftDir(runsDir: string, shiftId: string): string {
  const dir = join(runsDir, ShiftId.parse(shiftId));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function toText(file: LogFile, events: ActivityEvent[]): string {
  return events.map((event) => `${file.format(event)}\n`).join("");
}

/** Adds the lines a crash left out. A file that is damaged in any other way is written again from the database. */
function repairFile(dir: string, file: LogFile, events: ActivityEvent[]): void {
  const path = join(dir, file.name);
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n") : [""];
  const tornLine = lines.pop();
  const intact =
    tornLine === "" &&
    lines.every((line, i) => {
      const event = events[i];
      return event !== undefined && file.isFor(line, event);
    });
  if (intact) appendFileSync(path, toText(file, events.slice(lines.length)));
  else writeFileSync(path, toText(file, events));
}

function repairAll(store: Store, runsDir: string): void {
  for (const shiftId of store.eventShiftIds()) {
    const dir = makeShiftDir(runsDir, shiftId);
    const events = store.events(shiftId);
    for (const file of LOG_FILES) repairFile(dir, file, events);
  }
}

function findSecrets(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([name]) => /_(?:TOKEN|KEY|SECRET)$/.test(name))
    .map(([, value]) => value ?? "")
    .filter((value) => value.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length); // Longest first, so a secret that contains another is removed whole.
}

/** Gives the function that replaces every secret of the environment in a text. */
export function createRedactor(env: NodeJS.ProcessEnv = process.env): (text: string) => string {
  const secrets = findSecrets(env);
  return (text) => secrets.reduce((rest, secret) => rest.replaceAll(secret, "[redacted]"), text);
}

function redact(event: ActivityEvent, clean: (text: string) => string): ActivityEvent {
  return ActivityEvent.parse(Object.fromEntries(Object.entries(event).map(([name, text]) => [name, clean(text)])));
}

/**
 * Stores events and writes them to `runsDir/<shiftId>/log.jsonl` and `log.txt`, in the order the database has them.
 * Creating it repairs those files, so only the process that emits events (the crew) should create one.
 */
export function createEventLog(store: Store, runsDir: string, env: NodeJS.ProcessEnv = process.env): EventLog {
  const redactor = createRedactor(env);
  repairAll(store, runsDir);

  return {
    emit(event) {
      const clean = redact(event, redactor);
      // Before the insert: a folder that cannot be made must not leave an event that every later start fails on.
      const dir = makeShiftDir(runsDir, clean.shiftId);
      if (!store.appendEvent(clean)) return;
      for (const file of LOG_FILES) appendFileSync(join(dir, file.name), toText(file, [clean]));
    },
  };
}
