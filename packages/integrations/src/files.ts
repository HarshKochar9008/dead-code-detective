import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, relative, sep } from "node:path";
import { type Worktrees, worktreeName } from "./worktree.ts";

const MAX_FILE_BYTES = 1_000_000;
const MAX_RESULT = 20_000;
const MAX_LINE = 400;
const MAX_MATCHES_PER_FILE = 20;
const MIN_SEARCH = 2;
const MAX_SEARCH = 200;
const LOG_LENGTH = 20;
const GIT_TIMEOUT_MS = 30_000;
const ENV_FILE = /(?:^|\/)\.env[^/]*(?:\/|$)/i;
const GIT_FOLDER = /(?:^|\/)\.git(?:\/|$)/i;
const NO_ENV_FILES = [":(exclude,icase,glob)**/.env*", ":(exclude,icase,glob)**/.env*/**"];

/** Any file that may hold secrets, such as `.env.production`, or a file in a folder with such a name. */
export const isEnvFile = (path: string) => ENV_FILE.test(path);

export interface Place {
  worktrees: Worktrees;
  repo: string;
  commit: string;
  name: string;
}

const clipped = (line: string) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}...` : line);

/** The lines that fit into one result. */
function fitting(lines: string[]): string[] {
  let size = 0;
  const end = lines.findIndex((line) => (size += line.length + 1) > MAX_RESULT);
  return end === -1 ? lines : lines.slice(0, end);
}

/**
 * What a model may see of a repository: the files of one commit, checked out in a worktree of its own. Nothing here
 * changes anything, and nothing outside the worktree, in `.git` or in an environment file can be read.
 */
export class RepoFiles {
  readonly #place: Place;
  readonly #root: string;

  constructor(place: Place) {
    this.#place = place;
    this.#root = realpathSync(place.worktrees.pathOf(place.repo, place.name));
  }

  /** Numbered lines from `first` on, as many as fit. */
  readFile(path: string, first = 1): string {
    const bytes = readFileSync(this.#textFile(path));
    if (bytes.includes(0)) throw new Error(`${path} is a binary file`);
    const all = bytes.toString("utf8").replace(/\n$/, "").split("\n");
    if (first > all.length) throw new Error(`${path} has only ${all.length} lines`);
    const lines = fitting(all.slice(first - 1).map((line, i) => `${first + i}\t${clipped(line)}`));
    const next = first + lines.length;
    return [...lines, ...(next > all.length ? [] : [`(continues at line ${next})`])].join("\n");
  }

  /** The lines of tracked text files that contain exactly this text, as `path:line:text`. */
  async searchText(text: string): Promise<string> {
    const wanted = text.trim();
    if (wanted.length < MIN_SEARCH || wanted.length > MAX_SEARCH || /[\n\0]/.test(wanted)) {
      throw new Error(`Search for one line of at least ${MIN_SEARCH} and at most ${MAX_SEARCH} characters`);
    }
    const options = ["-n", "-I", "-F", "--no-color", "--no-textconv", `--max-count=${MAX_MATCHES_PER_FILE}`];
    // In the commit and not in the folder, so that git follows no link.
    const { commit } = this.#place;
    const out = await this.#git(["grep", ...options, "-e", wanted, commit, "--", ".", ...NO_ENV_FILES], [0, 1]);
    const found = out.split("\n").filter((line) => line.startsWith(`${commit}:`));
    if (found.length === 0) return "Nothing found";
    const lines = fitting(found.map((line) => clipped(line.slice(commit.length + 1))));
    const isCut = lines.length < found.length;
    return [...lines, ...(isCut ? ["(there are more matches: search for something longer)"] : [])].join("\n");
  }

  /** The newest commits that changed a file or folder, each with its date and first line. */
  async gitLog(path: string): Promise<string> {
    this.#checkName(path, path);
    // A target may have put a signature program into the settings of its clone.
    const options = ["--no-show-signature", "--no-color", "-n", String(LOG_LENGTH), "--format=%h %as %s"];
    const out = await this.#git(["log", ...options, this.#place.commit, "--", `:(literal)${path}`], [0]);
    return out === "" ? "No commit changed it" : fitting(out.split("\n").map(clipped)).join("\n");
  }

  async #git(args: string[], accepted: number[]): Promise<string> {
    const { worktrees, repo, name } = this.#place;
    const { code, out } = await worktrees.tryGitIn(repo, name, args, GIT_TIMEOUT_MS);
    if (!accepted.includes(code)) throw new Error(`git ${args[0]} failed: ${out.trim().slice(0, MAX_LINE)}`);
    return out.trim();
  }

  /** Throws unless the path, relative to the root, is one that may be read. `asked` is how the model named it. */
  #checkName(path: string, asked: string): void {
    const clean = normalize(path);
    const leaves = isAbsolute(path) || path.includes("\0") || path.split(sep).includes("..");
    if (leaves || GIT_FOLDER.test(clean) || isEnvFile(clean)) {
      throw new Error(`${JSON.stringify(asked)} may not be read: only files of the repository, without .git and .env files`);
    }
  }

  #textFile(path: string): string {
    this.#checkName(path, path);
    let file: string;
    try {
      file = realpathSync(join(this.#root, path));
    } catch {
      throw new Error(`There is no file ${path}`);
    }
    // Again for where the links on the way lead.
    this.#checkName(relative(this.#root, file), path);
    const stats = statSync(file);
    if (!stats.isFile()) throw new Error(`${path} is not a file`);
    if (stats.size > MAX_FILE_BYTES) throw new Error(`${path} is too large to read`);
    return file;
  }
}

export type WithFiles = <T>(repo: string, commit: string, act: (files: RepoFiles) => T | Promise<T>) => Promise<T>;

/** Checks out a commit just for one use of its files. No code of the repository runs in that worktree. */
export function createFiles(worktrees: Worktrees): WithFiles {
  return async (repo, commit, act) => {
    const name = worktreeName("agent", repo, commit);
    await worktrees.freshWorktree(repo, commit, name);
    try {
      return await act(new RepoFiles({ worktrees, repo, commit, name }));
    } finally {
      await worktrees.removeWorktree(repo, name);
    }
  };
}
