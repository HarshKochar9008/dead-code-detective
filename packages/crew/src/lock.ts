import { existsSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "@dcd/store";
import { z } from "zod";

/** The process that holds a data folder. `startedAt` tells it from a later process with the same number. */
export const LockOwner = z.strictObject({
  pid: z.int().positive(),
  /** In clock ticks since the computer started, or null where the system does not say. */
  startedAt: z.string().nullable(),
});
export type LockOwner = z.infer<typeof LockOwner>;

export class CrewRunningError extends Error {
  override name = "CrewRunningError";
  constructor() {
    super("Another crew is already running");
  }
}

const fileIn = (dir: string) => join(dir, "crew.lock");

/** When a process started, from /proc. Undefined if there is none, or if it is dead and only waits for its parent. */
function startTime(pid: number, proc: string): string | undefined {
  try {
    const stat = readFileSync(join(proc, String(pid), "stat"), "utf8");
    // The second field is the program's name, which may hold spaces and brackets. The state follows it.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[0] === "Z" ? undefined : fields[19];
  } catch {
    return undefined;
  }
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other error, such as a missing permission, means that the process is there.
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

/** Whether this very process still runs, and not just another one that got its number. */
export function isRunning({ pid, startedAt }: LockOwner, proc = "/proc"): boolean {
  if (startedAt === null || !existsSync(join(proc, "self", "stat"))) return exists(pid);
  return startTime(pid, proc) === startedAt;
}

/** Who holds the folder. Undefined if nobody does, or if the holder is dead. */
export function lockOwner(dir: string): LockOwner | undefined {
  try {
    const owner = LockOwner.parse(JSON.parse(readFileSync(fileIn(dir), "utf8")));
    return isRunning(owner) ? owner : undefined;
  } catch {
    return undefined;
  }
}

/** Takes the folder for this process, also from a dead one, and gives the function that lets go of it. */
export function acquireLock(dir: string, store: Store): () => void {
  const file = fileIn(dir);
  const draft = `${file}.${process.pid}`;
  // Only one process at a time can be in a transaction, so two cannot both take over the same dead one's lock.
  store.transaction(() => {
    if (lockOwner(dir)) throw new CrewRunningError();
    rmSync(file, { force: true });
    const owner: LockOwner = { pid: process.pid, startedAt: startTime(process.pid, "/proc") ?? null };
    writeFileSync(draft, JSON.stringify(owner));
    // Linking fails if the file is there, and shows it only with its whole content.
    linkSync(draft, file);
    rmSync(draft);
  });
  return () => rmSync(file, { force: true });
}
