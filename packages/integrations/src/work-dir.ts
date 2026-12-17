import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const PROJECT_DIR = realpathSync(resolve(import.meta.dirname, "..", "..", ".."));
/** Node, npm and git use these from every folder above the one they run in. */
const SHARED = ["node_modules", "package.json", ".git"];

/** The real path of a folder that may not exist yet. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return dirname(path) === path ? path : join(realPath(dirname(path)), basename(path));
  }
}

function isInside(dir: string, parent: string): boolean {
  const path = relative(parent, dir);
  return path !== ".." && !path.startsWith("../") && !isAbsolute(path);
}

function problemOf(dir: string): string | undefined {
  if (isInside(dir, PROJECT_DIR)) return `it is inside this project, whose packages ${basename(dir)} would then use`;
  for (let folder = dir; ; folder = dirname(folder)) {
    const shared = SHARED.find((name) => lstatSync(join(folder, name), { throwIfNoEntry: false }));
    if (shared !== undefined) return `${folder} has a ${shared}, which the repositories in it would use`;
    if (dirname(folder) === folder) return undefined;
  }
}

/**
 * Gives the real path of a folder for checked-out repositories, or refuses it. With packages above it, a repository
 * could pass its checks although it lacks a dependency that it needs.
 */
export function safeWorkDir(path: string): string {
  if (!isAbsolute(path)) throw new Error(`WORK_DIR cannot be ${path}: it must be an absolute path`);
  const dir = realPath(path);
  const problem = problemOf(dir);
  if (problem === undefined) return dir;
  throw new Error(`WORK_DIR cannot be ${dir}: ${problem}. Set WORK_DIR to a folder outside of it, such as /var/tmp/crew`);
}

/** The folder for clones, worktrees and their homes: `WORK_DIR`, or one in the user's cache. Nothing is made. */
export function readWorkDir(env: NodeJS.ProcessEnv): string {
  const given = env.WORK_DIR?.trim();
  if (given) return safeWorkDir(given);
  const cache = env.XDG_CACHE_HOME ?? "";
  const home = env.HOME ?? homedir();
  return safeWorkDir(join(isAbsolute(cache) ? cache : join(home, ".cache"), "dead-code-detective"));
}
