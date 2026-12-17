import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { isStillDeclared } from "@dcd/analysis";
import type { Candidate } from "@dcd/contracts";
import { isLockfile } from "./package-manager.ts";
import { RefusedError } from "./types.ts";
import type { Worktrees } from "./worktree.ts";

const MAX_DIFF_BYTES = 1_000_000;
const EXTRA_LINES = 10;
const SHOWN_PATHS = 5;
const NONE = "000000";
const SYMLINK = "120000";
const ENV_FILE = /(?:^|\/)\.env[^/]*(?:\/|$)/i;
const CI_FOLDERS = new Set([".github", ".gitlab", ".circleci", ".buildkite", ".woodpecker"]);
const CI_FILE = /^(?:\.?(?:gitlab-ci|travis|appveyor|drone|woodpecker)|azure-pipelines|bitbucket-pipelines)\.ya?ml$|^jenkinsfile$/i;
/** Nothing in the target's configuration may change what is compared. A rename counts as two changed files. */
const PLAIN_DIFF = ["diff-tree", "-r", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"];

/** A worktree, and the commit that everything in it is compared with. */
export interface Checkout {
  worktrees: Worktrees;
  repo: string;
  name: string;
  dir: string;
  base: string;
}

export interface FileChange {
  path: string;
  /** Git's modes. `000000` where there is no file. */
  before: string;
  after: string;
  /** Null for a binary file. */
  added: number | null;
  removed: number | null;
}

export interface Change {
  /** Git's id of the whole content. */
  tree: string;
  files: FileChange[];
}

export interface Rules {
  findings: Candidate[];
  allowed: string[];
  /** The only lockfile that may change. */
  lockfile: string | undefined;
}

/**
 * Runs git with an index of our own, made from the base commit. So neither what is staged, committed or checked out
 * in the worktree counts, nor a mark in its index that hides a file.
 */
async function withOwnIndex<T>(
  { worktrees, repo, name, base }: Checkout,
  act: (git: (...args: string[]) => Promise<string>) => Promise<T>,
): Promise<T> {
  const index = join(worktrees.homeOf(name), "crew.index");
  mkdirSync(worktrees.homeOf(name), { recursive: true });
  rmSync(index, { force: true });
  const git = (...args: string[]) => worktrees.gitIn(repo, name, args, { GIT_INDEX_FILE: index });
  await git("read-tree", base);
  return act(git);
}

/** The output of a git diff, through a file because `exec` keeps only the end of a long output. */
async function diffTo({ worktrees, repo, name, base }: Checkout, tree: string, ...args: string[]): Promise<string> {
  const file = join(worktrees.homeOf(name), "crew.diff");
  await worktrees.gitIn(repo, name, [...PLAIN_DIFF, ...args, `--output=${file}`, base, tree]);
  if (statSync(file).size > MAX_DIFF_BYTES) throw new RefusedError("The change is refused: its diff is over 1 MB");
  return readFileSync(file, "utf8");
}

const lineCount = (text = "") => (text === "-" ? null : Number(text));

/** Reads `--raw --numstat -z`: first the modes and path of every file, then its line counts and path. */
function parseFiles(output: string): FileChange[] {
  const files = new Map<string, FileChange>();
  const parts = output.split("\0");
  for (let part = parts.shift(); part; part = parts.shift()) {
    if (part.startsWith(":")) {
      const path = parts.shift() ?? "";
      const [before = NONE, after = NONE] = part.slice(1).split(" ");
      files.set(path, { path, before, after, added: 0, removed: 0 });
    } else {
      const [added, removed, ...path] = part.split("\t");
      const file = files.get(path.join("\t"));
      if (file) Object.assign(file, { added: lineCount(added), removed: lineCount(removed) });
    }
  }
  return [...files.values()];
}

/** What is different from the base commit now, also in files that git does not know yet. */
export async function readChange(checkout: Checkout): Promise<Change> {
  const tree = await withOwnIndex(checkout, async (git) => {
    await git("add", "--all");
    return git("write-tree");
  });
  return { tree, files: parseFiles(await diffTo(checkout, tree, "--raw", "--numstat", "-z")) };
}

/** The change as text. Refuses one that is too long to review. */
export function readDiff(checkout: Checkout, { tree }: Change): Promise<string> {
  return diffTo(checkout, tree, "--patch", "--unified=3");
}

/** Undoes whatever happened to one file. */
export async function restoreFile(checkout: Checkout, path: string): Promise<void> {
  await withOwnIndex(checkout, (git) => git("checkout-index", "--force", "--", path));
}

export function linesOf(files: FileChange[]): { added: number; removed: number } {
  const total = (of: (file: FileChange) => number | null) => files.reduce((sum, file) => sum + (of(file) ?? 0), 0);
  return { added: total(({ added }) => added), removed: total(({ removed }) => removed) };
}

function isCiFile(path: string): boolean {
  return CI_FOLDERS.has(path.split("/")[0]?.toLowerCase() ?? "") || CI_FILE.test(posix.basename(path));
}

/** What is wrong with changing a file, even when it is one of those that may change. */
function problemOfFile({ path, before, after, added }: FileChange, { findings, lockfile }: Rules): string | undefined {
  if (ENV_FILE.test(path)) return `${path} is an environment file`;
  if (isCiFile(path)) return `${path} is a CI file`;
  if (isLockfile(path) && path !== lockfile) return `${path} is a lockfile`;
  if ([before, after].includes(SYMLINK)) return `${path} is or was a symbolic link`;
  if (added === null) return `${path} is a binary file`;
  if (before !== NONE && after !== NONE && before !== after) return `it changes the mode of ${path}`;
  // Otherwise every export would be gone with the file, also those that are in use.
  const isPartOnly = findings.some((each) => each.path === path) && !findings.some(({ type }) => type === "unused-file");
  return after === NONE && isPartOnly ? `it deleted ${path}, of which only a part is unused` : undefined;
}

function problemOfLines(files: FileChange[]): string | undefined {
  const { added, removed } = linesOf(files);
  return added - removed > EXTRA_LINES ? `it adds ${added} lines and removes ${removed}` : undefined;
}

function problemOfFindings(dir: string, findings: Candidate[]): string | undefined {
  const left = findings.find((finding) => {
    const file = join(dir, finding.path);
    return existsSync(file) && isStillDeclared(readFileSync(file, "utf8"), finding);
  });
  return left && `${left.symbol} is still in ${left.path}`;
}

function problemOf(dir: string, files: FileChange[], rules: Rules): string | undefined {
  if (files.length === 0) return "Tirion changed nothing";
  const outside = files.map(({ path }) => path).filter((path) => !rules.allowed.includes(path));
  if (outside.length > 0) {
    const more = outside.length > SHOWN_PATHS ? ` and ${outside.length - SHOWN_PATHS} more` : "";
    return `${outside.slice(0, SHOWN_PATHS).join(", ")}${more} changed, outside the files that may change`;
  }
  return (
    files.map((file) => problemOfFile(file, rules)).find((problem) => problem !== undefined) ??
    problemOfLines(files) ??
    problemOfFindings(dir, rules.findings)
  );
}

/** Refuses a change that does anything but remove what was found. */
export function checkChange(dir: string, { files }: Change, rules: Rules): void {
  const problem = problemOf(dir, files, rules);
  if (problem !== undefined) throw new RefusedError(`The change is refused: ${problem}`);
}

/** Commits the change on top of the base commit, without touching the worktree, and points the branch at it. */
export async function commitChange(
  { worktrees, repo, name, base }: Checkout,
  { tree }: Change,
  { branch, message, email }: { branch: string; message: string; email: string },
): Promise<string> {
  const who = "Dead Code Detective";
  const identity = {
    GIT_AUTHOR_NAME: who,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: who,
    GIT_COMMITTER_EMAIL: email,
  };
  const commit = await worktrees.gitIn(repo, name, ["commit-tree", tree, "-p", base, "-m", message], identity);
  await worktrees.gitIn(repo, name, ["update-ref", `refs/heads/${branch}`, commit]);
  return commit;
}
