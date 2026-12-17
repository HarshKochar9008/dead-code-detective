import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KnipError, codeHash, dropProject, findCandidates, score, traceReferences } from "@dcd/analysis";
import { Commit } from "@dcd/contracts";
import { z } from "zod";
import { installPackages } from "./checks.ts";
import type { RepoConfig } from "./repos.ts";
import { InfraError, type Integrations } from "./types.ts";
import { type Worktrees, worktreeName } from "./worktree.ts";

/** The newest commit, and the one before it, whose last units may still be under way. */
const MAX_PER_REPO = 2;

/** What is known of a checked-out commit. It is in a file, so that a restarted crew can go on using the folder. */
const Checkout = z.object({
  repo: z.string(),
  commit: Commit,
  /** The two that end in "ing" are left behind only by a kill, and then the folder is made again. */
  state: z.enum(["making", "made", "installing", "installed"]),
});
type Checkout = z.infer<typeof Checkout>;

export interface AnalysisOptions {
  worktrees: Worktrees;
  repos: readonly RepoConfig[];
  limits?: { installMs?: number; knipMs?: number };
}

export type Analysis = Pick<Integrations, "scan" | "references" | "codeHash" | "score"> &
  Required<Pick<Integrations, "tidy">>;

/** One folder for each commit that is analysed, kept until newer commits need the room or `clear` is called. */
class Checkouts {
  readonly #worktrees: Worktrees;
  readonly #repos: readonly RepoConfig[];
  readonly #installMs: number | undefined;
  readonly #records: string;

  constructor({ worktrees, repos, limits }: AnalysisOptions) {
    this.#worktrees = worktrees;
    this.#repos = repos;
    this.#installMs = limits?.installMs;
    this.#records = join(worktrees.workDir, "analysis");
  }

  /** The folder with this commit, with its packages installed if they are needed. */
  async at(repo: string, commit: string, { packages }: { packages: boolean }): Promise<string> {
    const name = worktreeName("analysis", repo, commit);
    const dir = this.#worktrees.pathOf(repo, name);
    let state = existsSync(dir) ? this.#read(name)?.state : undefined;
    if (state !== "made" && state !== "installed") {
      await this.#makeRoom(repo, name);
      this.#write(name, { repo, commit, state: "making" });
      await this.#worktrees.freshWorktree(repo, commit, name);
      state = "made";
      this.#write(name, { repo, commit, state });
    }
    if (packages && state === "made") {
      this.#write(name, { repo, commit, state: "installing" });
      await this.#install(dir);
      this.#write(name, { repo, commit, state: "installed" });
    }
    const now = new Date();
    utimesSync(this.#fileOf(name), now, now);
    return dir;
  }

  async clear(): Promise<void> {
    for (const { repo } of this.#repos) await this.#drop(repo, this.#namesOf(repo));
  }

  /** Without its packages a repository can still be analysed: what they would have shown then counts as undecided. */
  async #install(dir: string): Promise<void> {
    const { workDir, signal } = this.#worktrees;
    const limits = this.#installMs === undefined ? {} : { installMs: this.#installMs };
    try {
      await installPackages(dir, { workDir, signal, limits });
    } catch (error) {
      if (!(error instanceof InfraError) || signal?.aborted) throw error;
    }
  }

  async #makeRoom(repo: string, name: string): Promise<void> {
    const usedAt = (each: string) => statSync(this.#fileOf(each)).mtimeMs;
    const others = this.#namesOf(repo).filter((each) => each !== name);
    const oldest = others.toSorted((a, b) => usedAt(b) - usedAt(a)).slice(MAX_PER_REPO - 1);
    await this.#drop(repo, oldest);
  }

  async #drop(repo: string, names: string[]): Promise<void> {
    for (const name of names) {
      dropProject(this.#worktrees.pathOf(repo, name));
      await this.#worktrees.removeWorktree(repo, name);
      rmSync(this.#fileOf(name), { force: true });
    }
  }

  #namesOf(repo: string): string[] {
    const files = existsSync(this.#records) ? readdirSync(this.#records) : [];
    const names = files.filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length));
    return names.filter((name) => this.#read(name)?.repo === repo);
  }

  #fileOf(name: string): string {
    return join(this.#records, `${name}.json`);
  }

  #read(name: string): Checkout | undefined {
    try {
      return Checkout.parse(JSON.parse(readFileSync(this.#fileOf(name), "utf8")));
    } catch {
      return undefined;
    }
  }

  /** A rename, so that a kill leaves the old record or the new one, and never half of one. */
  #write(name: string, checkout: Checkout): void {
    mkdirSync(this.#records, { recursive: true });
    const draft = join(this.#records, `${name}.draft`);
    writeFileSync(draft, JSON.stringify(checkout));
    renameSync(draft, this.#fileOf(name));
  }
}

/** A knip that only took too long may manage next time. */
async function withKnip<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof KnipError && error.timedOut) throw new InfraError(error.message, { cause: error });
    throw error;
  }
}

/** The functions of `Integrations` that look at code, in a folder where the repository's packages are installed. */
export function createAnalysis(options: AnalysisOptions): Analysis {
  const checkouts = new Checkouts(options);
  const { knipMs } = options.limits ?? {};
  const knip = knipMs === undefined ? {} : { timeoutMs: knipMs };
  return {
    score,
    async scan(repo, commit) {
      const dir = await checkouts.at(repo, commit, { packages: true });
      return withKnip(() => findCandidates(dir, knip));
    },
    async references(repo, commit, candidate) {
      const dir = await checkouts.at(repo, commit, { packages: true });
      return withKnip(() => traceReferences(dir, candidate, knip));
    },
    async codeHash(repo, commit, candidate) {
      // Only the code itself counts here, so a closed pull request does not cost an install.
      return codeHash(await checkouts.at(repo, commit, { packages: false }), candidate);
    },
    tidy: () => checkouts.clear(),
  };
}
