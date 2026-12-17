import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { CheckResult, ValidationReport } from "@dcd/contracts";
import type { Store } from "@dcd/store";
import { z } from "zod";
import { removedTestCount } from "./diff.ts";
import { childPath, clearHome, exec } from "./exec.ts";
import { type Manager, type ManagerPlace, isNetworkError, managerOf, provide } from "./package-manager.ts";
import { testCount } from "./test-count.ts";
import { InfraError, type Integrations } from "./types.ts";
import { type Worktrees, worktreeName } from "./worktree.ts";

const TAIL_LENGTH = 2_000;
const LIMITS = { installMs: 10 * 60_000, checkMs: 15 * 60_000 };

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
  workDir: string;
  limits?: Partial<typeof LIMITS>;
  signal?: AbortSignal | undefined;
}

interface Target extends ManagerPlace {
  limits: typeof LIMITS;
}

const notAvailable = (name: CheckName, tail = ""): CheckResult => ({ name, status: "not-available", ms: 0, tail });

async function runCheck(target: Target, name: CheckName, cmd: string, args: string[]): Promise<CheckResult> {
  const { dir, env, limits, signal } = target;
  const timeoutMs = name === "install" ? limits.installMs : limits.checkMs;
  const start = performance.now();
  const { code, out, timedOut } = await exec(cmd, args, { cwd: dir, env, signal, timeoutMs });
  if (timedOut) throw new InfraError(`The check ${name} took longer than its limit of ${timeoutMs / 1000} s`);
  const tail = stripVTControlCharacters(out).trim().slice(-TAIL_LENGTH);
  if (name === "install" && code !== 0 && isNetworkError(out)) {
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

/** Gives what runs in a folder a new and empty home, and ends whatever still uses it afterwards. */
async function withTarget<T>(
  dir: string,
  { workDir, limits, signal }: RunChecksOptions,
  act: (target: Target) => Promise<T>,
): Promise<T> {
  const home = join(workDir, "home", basename(dir));
  await clearHome(home);
  mkdirSync(home, { recursive: true });
  const env = { PATH: childPath(), HOME: home };
  try {
    return await act({ dir, env, limits: { ...LIMITS, ...limits }, signal });
  } finally {
    await clearHome(home);
  }
}

/**
 * Installs what a target needs and runs its own checks. They may change files, so give them a folder of their own. A
 * check that does not end in time is an InfraError, because it says nothing about the code.
 */
export function runChecks(dir: string, options: RunChecksOptions): Promise<CheckResult[]> {
  return withTarget(dir, options, checkAll);
}

/** Only installs what a target needs, in the same way as before its checks. */
export function installPackages(dir: string, options: RunChecksOptions): Promise<CheckResult> {
  return withTarget(dir, options, (target) => install(target, managerOf(dir)));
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
    const name = worktreeName("checks", repo, commit);
    const { workDir, signal } = worktrees;
    const dir = await worktrees.freshWorktree(repo, commit, name);
    try {
      return await runChecks(dir, { workDir, signal, ...(limits && { limits }) });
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
