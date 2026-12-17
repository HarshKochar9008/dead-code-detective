import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Commit } from "@dcd/contracts";
import { type ExecResult, clearHome, endProcessesIn, exec } from "./exec.ts";
import { type RepoConfig, configOf } from "./repos.ts";
import { InfraError } from "./types.ts";
import { safeWorkDir } from "./work-dir.ts";

const GIT_TIMEOUT_MS = 10 * 60_000;
const PROBE_TIMEOUT_MS = 30_000;
const WORKTREE_NAME = /^[A-Za-z0-9][\w.-]{0,99}$/;
/** Trying again does not help with these. GitHub asks for a username when a repository does not exist. */
const PERMANENT = [
  /not found|could not read Username|Authentication failed|does not appear to be a git repository/i,
  /returned error: 40[13]|Permission to \S+ denied|\[remote rejected\]|does not match any/i,
];
/** Except where the remote says that it has a problem itself. */
const TEMPORARY = /rate limit|internal server error|cannot lock ref/i;

/** Answers git's question for the name, and then for the password. The token itself is not in the file. */
const ASKPASS = `#!/bin/sh
case "$1" in
Username*) echo x-access-token ;;
*) printf '%s\\n' "$DCD_GIT_TOKEN" ;;
esac
`;

/**
 * A target's install can write to the configuration of its clone, as husky does for hooks, so these are given on every
 * call. Housekeeping would go on in the background after the call.
 */
const SAFE_CONFIG = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "gc.auto=0", "maintenance.auto=false"];
const SAFE_ARGS = SAFE_CONFIG.flatMap((setting) => ["-c", setting]);
const SAFE_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

export interface WorktreesOptions {
  /** Refused when packages or a repository above it could take part in what a target does. */
  workDir: string;
  /** Any other repository is refused. */
  repos: readonly RepoConfig[];
  cloneUrl?: (repo: string) => string;
  gitTimeoutMs?: number;
  signal?: AbortSignal;
}

interface GitOptions {
  /** Instead of the clone. */
  gitDir?: string;
  /** The worktree whose files git uses. */
  tree?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

/** A worktree's name that is the same each time, and different for each purpose, repository and commit. */
export function worktreeName(purpose: string, repo: string, commit: string): string {
  const id = createHash("sha256").update(`${repo}\0${commit}`).digest("hex").slice(0, 12);
  return `${purpose}-${id}`;
}

const gitHubUrl = (repo: string) => `https://github.com/${repo}.git`;

/** The error for a git command that failed on the remote: an InfraError if a later try may succeed. */
export function remoteError(message: string, out: string): Error {
  const isPermanent = PERMANENT.some((each) => each.test(out)) && !TEMPORARY.test(out);
  const text = `${message}: ${out.trim()}`;
  return isPermanent ? new Error(text) : new InfraError(text);
}

/** The name of the worktree that a record of git is for. Git may have numbered the record itself. */
function worktreeOf(records: string, entry: string): string {
  const file = join(records, entry, "gitdir");
  return existsSync(file) ? basename(dirname(readFileSync(file, "utf8").trim())) : entry;
}

/** Local clones of the listed repositories under `repos/`, and folders with one commit of them under `worktrees/`. */
export class Worktrees {
  readonly workDir: string;
  readonly signal: AbortSignal | undefined;
  readonly #repos: readonly RepoConfig[];
  readonly #cloneUrl: (repo: string) => string;
  readonly #gitTimeoutMs: number;
  readonly #recovered = new Map<string, Promise<void>>();

  constructor({ workDir, repos, cloneUrl = gitHubUrl, gitTimeoutMs = GIT_TIMEOUT_MS, signal }: WorktreesOptions) {
    this.workDir = safeWorkDir(workDir);
    this.signal = signal;
    this.#repos = repos;
    this.#cloneUrl = cloneUrl;
    this.#gitTimeoutMs = gitTimeoutMs;
  }

  /** The home folder of everything that runs in a worktree. */
  homeOf(name: string): string {
    return join(this.workDir, "home", name);
  }

  /** Makes the folder again from the commit, without a branch, whatever an earlier run left there. */
  async freshWorktree(repo: string, commit: string, name: string): Promise<string> {
    const path = this.pathOf(repo, name);
    const at = Commit.parse(commit);
    // Once more, because the code of an earlier target may have written there.
    safeWorkDir(dirname(path));
    await this.#ensureCommit(repo, at);
    await this.removeWorktree(repo, name);
    await this.#gitOrThrow(repo, ["worktree", "add", "--quiet", "--detach", "--force", path, at]);
    return path;
  }

  /** Removes the folder, its home, the processes that still run there and git's record of it. */
  async removeWorktree(repo: string, name: string): Promise<void> {
    const path = this.pathOf(repo, name);
    await clearHome(this.homeOf(name));
    await endProcessesIn(path);
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    // Not `git worktree prune`, which keeps the locked record of a `git worktree add` that was killed.
    const records = join(this.#mirrorOf(repo), "worktrees");
    for (const entry of existsSync(records) ? readdirSync(records) : []) {
      if (worktreeOf(records, entry) === name) rmSync(join(records, entry), { recursive: true });
    }
  }

  /**
   * Runs git on the files of a worktree and gives what it printed. The clone is named, and not looked up in the
   * worktree's `.git` file, which whatever ran there may have changed.
   */
  gitIn(repo: string, name: string, args: string[], env: Record<string, string> = {}): Promise<string> {
    return this.#gitOrThrow(repo, args, { tree: this.pathOf(repo, name), env });
  }

  /** As `gitIn`, for a command whose exit code is an answer too. */
  tryGitIn(repo: string, name: string, args: string[], timeoutMs: number): Promise<ExecResult> {
    return this.#git(repo, args, { tree: this.pathOf(repo, name), timeoutMs });
  }

  /**
   * Why the repository cannot be cloned, or undefined if it can. Cloning uses no token. This touches neither the clone
   * nor the work folder, so it is safe while a crew runs.
   */
  async cloneProblem(repo: string): Promise<string | undefined> {
    configOf(this.#repos, repo);
    const cwd = mkdtempSync(join(tmpdir(), "dcd-probe-"));
    try {
      const args = [...SAFE_ARGS, "ls-remote", "--quiet", this.#cloneUrl(repo), "HEAD"];
      const env = { ...SAFE_ENV, HOME: cwd };
      const { code, out, timedOut } = await exec("git", args, { cwd, env, timeoutMs: PROBE_TIMEOUT_MS });
      if (timedOut) return `git got no answer within ${PROBE_TIMEOUT_MS / 1000} s`;
      return code === 0 ? undefined : out.trim();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  /**
   * Runs git with the commits of the clone but in a new repository, so that no setting a target left in its clone can
   * send the token elsewhere. `args` is given the remote's URL. Only this one git process has the token.
   */
  async gitWithToken(repo: string, token: string, args: (url: string) => string[]): Promise<ExecResult> {
    configOf(this.#repos, repo);
    await this.#recoverOnce(repo);
    const gitDir = mkdtempSync(join(this.#gitHomeOf(repo), "token-"));
    try {
      await this.#gitOrThrow(repo, ["init", "--quiet", "--bare"], { gitDir });
      writeFileSync(join(gitDir, "objects", "info", "alternates"), `${join(this.#mirrorOf(repo), "objects")}\n`);
      const askpass = join(gitDir, "askpass");
      writeFileSync(askpass, ASKPASS, { mode: 0o700 });
      const env = { GIT_ASKPASS: askpass, DCD_GIT_TOKEN: token };
      const sameHost = ["-c", "http.followRedirects=false"];
      return await this.#git(repo, [...sameHost, ...args(this.#cloneUrl(repo))], { gitDir, env });
    } finally {
      rmSync(gitDir, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** The first line of a commit's message. */
  async subjectOf(repo: string, commit: string): Promise<string> {
    configOf(this.#repos, repo);
    await this.#recoverOnce(repo);
    // Not `git show`, which may run a program that a target put in the settings of its clone.
    const text = await this.#gitOrThrow(repo, ["cat-file", "commit", Commit.parse(commit)]);
    const message = text.slice(text.indexOf("\n\n")).trim();
    return message.split("\n")[0] ?? "";
  }

  /** Where the worktree is, whether or not it has been made. */
  pathOf(repo: string, name: string): string {
    configOf(this.#repos, repo);
    if (!WORKTREE_NAME.test(name)) throw new Error(`${JSON.stringify(name)} is not a valid worktree name`);
    return join(this.workDir, "worktrees", name);
  }

  #mirrorOf(repo: string): string {
    return join(this.workDir, "repos", `${repo}.git`);
  }

  #gitHomeOf(repo: string): string {
    return join(this.workDir, "git-home", repo);
  }

  #recoverOnce(repo: string): Promise<void> {
    const recovery = this.#recovered.get(repo) ?? this.#recover(repo);
    this.#recovered.set(repo, recovery);
    return recovery;
  }

  async #ensureCommit(repo: string, commit: string): Promise<void> {
    await this.#recoverOnce(repo);
    if (await this.#hasCommit(repo, commit)) return;
    await this.#gitOrThrow(repo, ["init", "--quiet", "--bare"]);
    await this.#fetch(repo);
    if (!(await this.#hasCommit(repo, commit))) throw new Error(`${repo} has no commit ${commit}`);
  }

  /** Once per process: ends the git of a killed crew, and removes the locks that it held. */
  async #recover(repo: string): Promise<void> {
    const mirror = this.#mirrorOf(repo);
    await clearHome(this.#gitHomeOf(repo));
    mkdirSync(this.#gitHomeOf(repo), { recursive: true });
    mkdirSync(mirror, { recursive: true });
    const locks = readdirSync(mirror, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".lock"));
    for (const lock of locks) rmSync(join(mirror, lock), { force: true });
  }

  async #hasCommit(repo: string, commit: string): Promise<boolean> {
    const { code } = await this.#git(repo, ["cat-file", "-e", `${commit}^{commit}`]);
    return code === 0;
  }

  /** Into `refs/remotes`, so that pruning never touches the branches that the crew makes. */
  async #fetch(repo: string): Promise<void> {
    const refs = "+refs/heads/*:refs/remotes/origin/*";
    const { code, out } = await this.#git(repo, ["fetch", "--quiet", "--prune", "--no-tags", this.#cloneUrl(repo), refs]);
    if (code !== 0) throw remoteError(`git fetch failed for ${repo}`, out);
  }

  async #gitOrThrow(repo: string, args: string[], options?: GitOptions): Promise<string> {
    const { code, out } = await this.#git(repo, args, options);
    if (code !== 0) throw new Error(`git ${args[0]} failed for ${repo}: ${out.trim()}`);
    return out.trim();
  }

  /** Always names the clone: git would otherwise look for one in the folders above, and find our own repository. */
  async #git(repo: string, args: string[], options: GitOptions = {}): Promise<ExecResult> {
    const { tree, env, gitDir = this.#mirrorOf(repo), timeoutMs = this.#gitTimeoutMs } = options;
    const home = this.#gitHomeOf(repo);
    const where = [`--git-dir=${gitDir}`, ...(tree === undefined ? [] : [`--work-tree=${tree}`])];
    const result = await exec("git", [...SAFE_ARGS, ...where, ...args], {
      cwd: tree ?? home,
      timeoutMs,
      env: { ...env, ...SAFE_ENV, HOME: home },
      signal: this.signal,
    });
    if (!result.timedOut) return result;
    throw new InfraError(`git ${args[0]} for ${repo} took longer than ${timeoutMs / 1000} s`);
  }
}
