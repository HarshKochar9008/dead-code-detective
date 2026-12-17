import { constants, accessSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { delimiter, join, posix } from "node:path";
import { type ChildEnv, exec } from "./exec.ts";
import { InfraError, RefusedError } from "./types.ts";

const UPDATE_MS = 10 * 60_000;
const REASON_LENGTH = 2_000;
const NETWORK_ERROR = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|ERR_SOCKET_TIMEOUT)\b/;

/** The nearest first, in the order in which `managerOf` looks for them. */
const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

export interface Manager {
  name: "npm" | "pnpm" | "yarn";
  install: string[];
  /** Brings only the lockfile in line with the manifests. In CI some managers refuse to change it unless told to. */
  lock: string[];
}

/** Where a package manager runs. `env.PATH` changes when the manager has to be provided. */
export interface ManagerPlace {
  dir: string;
  env: ChildEnv & { PATH: string };
  signal: AbortSignal | undefined;
}

export const isNetworkError = (output: string) => NETWORK_ERROR.test(output);
export const isLockfile = (path: string) => LOCKFILES.includes(posix.basename(path));

export function managerOf(dir: string): Manager {
  const has = (file: string) => existsSync(join(dir, file));
  const npmLock = ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"];
  if (has("package-lock.json") || has("npm-shrinkwrap.json")) return { name: "npm", install: ["ci"], lock: npmLock };
  if (has("pnpm-lock.yaml")) {
    const lock = ["install", "--lockfile-only", "--no-frozen-lockfile", "--ignore-scripts"];
    return { name: "pnpm", install: ["install", "--frozen-lockfile"], lock };
  }
  if (!has("yarn.lock")) return { name: "npm", install: ["install", "--no-package-lock"], lock: npmLock };
  // Only the lockfile of yarn 2 and later has this part, and those versions renamed the flags.
  return readFileSync(join(dir, "yarn.lock"), "utf8").includes("__metadata:")
    ? { name: "yarn", install: ["install", "--immutable"], lock: ["install", "--mode=update-lockfile", "--no-immutable"] }
    : { name: "yarn", install: ["install", "--frozen-lockfile"], lock: ["install", "--ignore-scripts"] };
}

function isOnPath(program: string, path: string): boolean {
  return path.split(delimiter).some((folder) => {
    try {
      accessSync(join(folder, program), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** Puts a missing package manager on the target's PATH with corepack. Gives what is wrong when that cannot be done. */
export async function provide(manager: Manager["name"], { dir, env, signal }: ManagerPlace): Promise<string | undefined> {
  if (isOnPath(manager, env.PATH)) return undefined;
  const problem = `This repository needs ${manager}, which is not on PATH, and corepack`;
  if (!isOnPath("corepack", env.PATH)) return `${problem} is not there either`;
  const bin = join(env.HOME, "bin");
  mkdirSync(bin, { recursive: true });
  const args = ["enable", "--install-directory", bin, manager];
  const { code, out } = await exec("corepack", args, { cwd: dir, env, signal, timeoutMs: 60_000 });
  if (code !== 0) return `${problem} could not provide it: ${out.trim()}`;
  env.PATH = `${bin}${delimiter}${env.PATH}`;
  return undefined;
}

/** The lockfile that covers a manifest: the nearest one in its folder or above. Both paths are relative to the root. */
export function lockfileOf(root: string, manifest: string): string | undefined {
  for (let dir = posix.dirname(manifest); ; dir = posix.dirname(dir)) {
    const found = LOCKFILES.map((name) => posix.join(dir, name)).find((path) => existsSync(join(root, path)));
    if (found !== undefined || dir === ".") return found;
  }
}

/** Brings a lockfile in line with changed manifests, without running any script of a package. */
export async function updateLockfile(lockfile: string, place: ManagerPlace): Promise<void> {
  if (posix.basename(lockfile).startsWith("bun.")) throw new RefusedError(`Updating ${lockfile} is not supported`);
  const { name, lock } = managerOf(place.dir);
  const problem = await provide(name, place);
  if (problem !== undefined) throw new RefusedError(problem);
  const { dir: cwd, env, signal } = place;
  const { code, out, timedOut } = await exec(name, lock, { cwd, env, signal, timeoutMs: UPDATE_MS });
  if (code === 0 && !timedOut) return;
  const message = `${name} could not update ${lockfile}: ${out.trim().slice(-REASON_LENGTH)}`;
  throw timedOut || isNetworkError(out) ? new InfraError(message) : new RefusedError(message);
}
