import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { resolve as absolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { InfraError } from "./types.ts";

const KILL_AFTER_MS = 5_000;
const DRAIN_MS = 1_000;
const MAX_OUTPUT = 200_000;
const KILL_ROUNDS = 40;

export interface ExecOptions {
  cwd: string;
  timeoutMs: number;
  /** Added to PATH, HOME and CI, which are all that a child sees otherwise. */
  env?: Record<string, string>;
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

/** A home without the user's own configuration, for a caller that names none. */
function defaultHome(): string {
  const home = absolute(process.cwd(), "data", "home", "default");
  mkdirSync(home, { recursive: true });
  return home;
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
export function exec(cmd: string, args: string[], { cwd, timeoutMs, env, signal }: ExecOptions): Promise<ExecResult> {
  const stopped = () => new InfraError(`${cmd} was stopped before it finished`);
  if (signal?.aborted) return Promise.reject(stopped());
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { PATH: process.env.PATH ?? "", HOME: env?.HOME ?? defaultHome(), CI: "1", ...env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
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

/** Only where there is a /proc, so on Linux. */
function processesWithHome(home: string): number[] {
  return read(() => readdirSync("/proc"), [])
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => read(() => readFileSync(`/proc/${pid}/environ`, "utf8"), "").split("\0").includes(`HOME=${home}`))
    .map(Number);
}

/**
 * Removes a home folder made for children, and first every process that still uses it: one that left its process group,
 * or one whose crew was killed. Those would go on writing files and holding ports.
 */
export async function clearHome(home: string): Promise<void> {
  for (let round = 0; round < KILL_ROUNDS; round++) {
    const left = processesWithHome(home);
    if (left.length === 0) break;
    for (const pid of left) kill(pid, "SIGKILL");
    await sleep(25);
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
