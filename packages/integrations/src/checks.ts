import { createHash } from "node:crypto";
import { constants, accessSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, delimiter, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { CheckResult, ValidationReport } from "@dcd/contracts";
import type { Store } from "@dcd/store";
import { z } from "zod";
import { removedTestCount } from "./diff.ts";
import { clearHome, exec } from "./exec.ts";
import { testCount } from "./test-count.ts";
import { InfraError, type Integrations } from "./types.ts";
import type { Worktrees } from "./worktree.ts";

const TAIL_LENGTH = 2_000;
const LIMITS = { installMs: 10 * 60_000, checkMs: 15 * 60_000 };
const NETWORK_ERROR = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|ERR_SOCKET_TIMEOUT)\b/;

type CheckName = CheckResult["name"];

/** The checks that follow the install, in order, with the scripts that count as each. */
const SCRIPTS: readonly (readonly [CheckName, readonly string[]])[] = [
  ["types", ["typecheck", "type-check", "types", "tsc"]],
  ["lint", ["lint"]],
  ["tests", ["test"]],
  ["build", ["build"]],
];

export interface RunChecksOptions {
  /** Where the target's home folder is made. */
  dataDir?: string;
  limits?: Partial<typeof LIMITS>;
  signal?: AbortSignal | undefined;
}

interface Target {
  dir: string;
  env: { PATH: string; HOME: string };
  limits: typeof LIMITS;
  signal: AbortSignal | undefined;
}

interface Manager {
  name: "npm" | "pnpm" | "yarn";
  install: string[];
}

const notAvailable = (name: CheckName, tail = ""): CheckResult => ({ name, status: "not-available", ms: 0, tail });

function managerOf(dir: string): Manager {
  const has = (file: string) => existsSync(join(dir, file));
  if (has("package-lock.json") || has("npm-shrinkwrap.json")) return { name: "npm", install: ["ci"] };
  if (has("pnpm-lock.yaml")) return { name: "pnpm", install: ["install", "--frozen-lockfile"] };
  if (!has("yarn.lock")) return { name: "npm", install: ["install", "--no-package-lock"] };
  // Only the lockfile of yarn 2 and later has this part, and those versions renamed the flag.
  const isModern = readFileSync(join(dir, "yarn.lock"), "utf8").includes("__metadata:");
  return { name: "yarn", install: ["install", isModern ? "--immutable" : "--frozen-lockfile"] };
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
async function provide(manager: Manager["name"], { dir, env, signal }: Target): Promise<string | undefined> {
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

async function runCheck(target: Target, name: CheckName, cmd: string, args: string[]): Promise<CheckResult> {
  const { dir, env, limits, signal } = target;
  const timeoutMs = name === "install" ? limits.installMs : limits.checkMs;
  const start = performance.now();
  const { code, out, timedOut } = await exec(cmd, args, { cwd: dir, env, signal, timeoutMs });
  if (timedOut) throw new InfraError(`The check ${name} took longer than its limit of ${timeoutMs / 1000} s`);
  const tail = stripVTControlCharacters(out).trim().slice(-TAIL_LENGTH);
  if (name === "install" && code !== 0 && NETWORK_ERROR.test(out)) {
    throw new InfraError(`The check install could not reach the network: ${tail}`);
  }
  const tests = name === "tests" ? testCount(out) : undefined;
  const ms = Math.round(performance.now() - start);
  return { name, status: code === 0 ? "pass" : "fail", ms, tail, ...(tests !== undefined && { tests }) };
}

async function install(target: Target, { name, install: args }: Manager): Promise<CheckResult> {
  if (!existsSync(join(target.dir, "package.json"))) return notAvailable("install", "There is no package.json");
  const problem = await provide(name, target);
  return problem === undefined
    ? runCheck(target, "install", name, args)
    : { name: "install", status: "fail", ms: 0, tail: problem };
}

const Manifest = z.object({ scripts: z.record(z.string(), z.string()).default({}).catch({}) });

/** The scripts that do something. `npm init` writes a test script that only says there are no tests. */
function scriptsOf(dir: string): Set<string> {
  const { scripts } = Manifest.parse(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")));
  const real = Object.entries(scripts).filter(([, text]) => text.trim() !== "" && !text.includes("no test specified"));
  return new Set(real.map(([name]) => name));
}

async function checkAll(target: Target): Promise<CheckResult[]> {
  const manager = managerOf(target.dir);
  const results = [await install(target, manager)];
  if (results[0]?.status !== "pass") {
    return [...results, ...SCRIPTS.map(([name]) => notAvailable(name, "Not run, because nothing was installed"))];
  }
  const scripts = scriptsOf(target.dir);
  const tsc = join(target.dir, "node_modules", ".bin", "tsc");
  const hasTsc = existsSync(join(target.dir, "tsconfig.json")) && existsSync(tsc);
  for (const [name, candidates] of SCRIPTS) {
    const script = candidates.find((each) => scripts.has(each));
    if (script !== undefined) results.push(await runCheck(target, name, manager.name, ["run", script]));
    else if (name === "types" && hasTsc) results.push(await runCheck(target, name, tsc, ["--noEmit"]));
    else results.push(notAvailable(name));
  }
  return results;
}

/**
 * Installs what a target needs and runs its own checks. They may change files, so give them a folder of their own. A
 * check that does not end in time is an InfraError, because it says nothing about the code.
 */
export async function runChecks(
  dir: string,
  { dataDir = "data", limits, signal }: RunChecksOptions = {},
): Promise<CheckResult[]> {
  const home = resolve(dataDir, "home", basename(dir));
  await clearHome(home);
  mkdirSync(home, { recursive: true });
  const env = { PATH: process.env.PATH ?? "", HOME: home };
  try {
    return await checkAll({ dir, env, limits: { ...LIMITS, ...limits }, signal });
  } finally {
    await clearHome(home);
  }
}

function isWorse(before: CheckResult, after: CheckResult | undefined, removedTests: number): boolean {
  if (before.status !== "pass") return false;
  if (after?.status !== "pass") return true;
  if (before.tests === undefined) return false;
  return after.tests === undefined || before.tests - after.tests > removedTests;
}

/** Whether the checks are as good as before. At most as many tests may be gone as the patch removed. */
export function compare(baseline: CheckResult[], after: CheckResult[], removedTests = 0): ValidationReport {
  const ok = !baseline.some((before) => {
    const now = after.find(({ name }) => name === before.name);
    return isWorse(before, now, removedTests);
  });
  return { ok, baseline, after };
}

export interface ChecksOptions extends Pick<RunChecksOptions, "limits"> {
  worktrees: Worktrees;
  save: Pick<Store, "survey">;
}

/** The functions of `Integrations` that run a target's checks, each time in a new worktree that is removed after. */
export function createChecks({ worktrees, save, limits }: ChecksOptions): Pick<Integrations, "baseline" | "validate"> {
  async function checksAt(repo: string, commit: string): Promise<CheckResult[]> {
    const id = createHash("sha256").update(`${repo}\0${commit}`).digest("hex").slice(0, 12);
    const name = `checks-${id}`;
    const { dataDir, signal } = worktrees;
    const dir = await worktrees.freshWorktree(repo, commit, name);
    try {
      return await runChecks(dir, { dataDir, signal, ...(limits && { limits }) });
    } finally {
      await worktrees.removeWorktree(repo, name);
    }
  }

  return {
    baseline: checksAt,
    async validate(repo, { baseCommit, commit, diff }) {
      const baseline = save.survey(repo, baseCommit)?.baseline ?? (await checksAt(repo, baseCommit));
      return compare(baseline, await checksAt(repo, commit), removedTestCount(diff));
    },
  };
}
