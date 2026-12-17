import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { delimiter, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { InfraError } from "./types.ts";

const KILL_AFTER_MS = 5_000;
const DRAIN_MS = 1_000;
const MAX_OUTPUT = 200_000;
const KILL_ROUNDS = 40;

/** Every caller says which home its child gets, because the real one holds the user's own configuration. */
export interface ChildEnv {
  HOME: string;
  [name: string]: string;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs: number;
  /** Added to PATH and CI, which are all that a child sees otherwise. */
  env: ChildEnv;
  /** What the command reads. Nothing unless given. */
  stdin?: string | undefined;
  /** Ends the command. The promise then rejects, because half a run says nothing. */
  signal?: AbortSignal | undefined;
}

export interface ExecResult {
  /** As a shell gives it: 128 and the signal's number when a signal ended the command. */
  code: number;
  /** What it wrote to stdout and stderr as it came, only the last 200 kB of it. */
  out: string;
  timedOut: boolean;
}

/** Our PATH without the programs of installed packages. `npm run` adds ours, and a target must not pass thanks to them. */
export function childPath(): string {
  const folders = (process.env.PATH ?? "").split(delimiter);
  return folders.filter((folder) => !folder.split(sep).includes("node_modules")).join(delimiter);
}

function kill(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // It has ended already.
  }
}

function startError(cmd: string, cwd: string, error: NodeJS.ErrnoException): Error {
  let reason = error.message;
  if (!existsSync(cwd)) reason = `the folder ${cwd} does not exist`;
  else if (error.code === "ENOENT") reason = "it is not installed or not on PATH";
  return new Error(`Could not run ${cmd}: ${reason}`);
}

/**
 * Runs a command without a shell, in its own process group. The whole group ends with the command, at the timeout, when
 * the signal aborts and when our own process exits.
 */
export function exec(cmd: string, args: string[], options: ExecOptions): Promise<ExecResult> {
  const { cwd, timeoutMs, env, stdin = "", signal } = options;
  const stopped = () => new InfraError(`${cmd} was stopped before it finished`);
  if (signal?.aborted) return Promise.reject(stopped());
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { PATH: childPath(), CI: "1", ...env },
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // A command may end without reading its input, which is for its exit code to judge.
    child.stdin.on("error", () => {}).end(stdin);
    let out = "";
    let timedOut = false;
    const timers: NodeJS.Timeout[] = [];
    const later = (ms: number, act: () => void) => timers.push(setTimeout(act, ms));

    const signalGroup = (name: NodeJS.Signals) => {
      if (child.pid !== undefined) kill(-child.pid, name);
    };
    const killGroup = () => signalGroup("SIGKILL");
    const stop = () => {
      signalGroup("SIGTERM");
      later(KILL_AFTER_MS, killGroup);
    };
    const cleanUp = () => {
      timers.forEach(clearTimeout);
      signal?.removeEventListener("abort", stop);
      process.removeListener("exit", killGroup);
    };
    const finish = (code: number | null, endedBy: NodeJS.Signals | null) => {
      cleanUp();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (signal?.aborted) reject(stopped());
      else resolve({ code: code ?? 128 + constants.signals[endedBy ?? "SIGKILL"], out: out.slice(-MAX_OUTPUT), timedOut });
    };

    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (text: string) => {
        out += text;
        if (out.length > 2 * MAX_OUTPUT) out = out.slice(-MAX_OUTPUT);
      });
    }
    later(timeoutMs, () => {
      timedOut = true;
      stop();
    });
    signal?.addEventListener("abort", stop, { once: true });
    process.once("exit", killGroup);
    child.on("error", (error) => {
      cleanUp();
      reject(startError(cmd, cwd, error));
    });
    child.on("exit", (code, endedBy) => {
      killGroup();
      // A process that left the group may hold the output open for ever, and then "close" never comes.
      later(DRAIN_MS, () => finish(code, endedBy));
    });
    child.on("close", finish);
  });
}

function read<T>(get: () => T, otherwise: T): T {
  try {
    return get();
  } catch {
    return otherwise;
  }
}

const hasVariable = (pid: string, variable: string) =>
  read(() => readFileSync(`/proc/${pid}/environ`, "utf8"), "").split("\0").includes(variable);

/** Kills until none is left, as one of them may start another. Finds them only where there is a /proc, so on Linux. */
async function killAll(matches: (pid: string) => boolean): Promise<void> {
  for (let round = 0; round < KILL_ROUNDS; round++) {
    const left = read(() => readdirSync("/proc"), []).filter((name) => /^\d+$/.test(name) && matches(name));
    if (left.length === 0) return;
    for (const pid of left) kill(Number(pid), "SIGKILL");
    await sleep(25);
  }
}

/**
 * Ends every child of ours, or of a crew that was killed, that still works in a folder. For children that have the
 * user's real home. CI=1 tells them from a terminal that the user opened there.
 */
export async function endProcessesIn(dir: string): Promise<void> {
  await killAll((pid) => {
    const cwd = read(() => readlinkSync(`/proc/${pid}/cwd`), "").replace(/ \(deleted\)$/, "");
    return `${cwd}/`.startsWith(`${dir}/`) && hasVariable(pid, "CI=1");
  });
}

/**
 * Removes a home folder made for children, and first every process that still uses it: one that left its process group,
 * or one whose crew was killed. Those would go on writing files and holding ports.
 */
export async function clearHome(home: string): Promise<void> {
  await killAll((pid) => hasVariable(pid, `HOME=${home}`));
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
