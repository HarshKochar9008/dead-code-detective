import type { Push, Store } from "@dcd/store";
import { RefusedError } from "./types.ts";
import { type Worktrees, remoteError } from "./worktree.ts";

const CREW_BRANCH = /^dead-code\/[A-Za-z0-9][\w-]*$/;
const DENIED = /returned error: 40[13]|Permission to \S+ denied|Authentication failed/i;
const SHORT = 7;

export interface PushOptions {
  worktrees: Worktrees;
  store: Pick<Store, "push" | "setPush">;
  token: string;
}

export interface PushTarget {
  repo: string;
  branch: string;
  /** One that is in the clone. */
  commit: string;
  /** The repository's default branch, as GitHub has it now. */
  defaultBranch: string;
}

/** Throws unless it is a branch of the crew, and none that the repository itself uses. */
export function assertCrewBranch(branch: string, protectedBranches: readonly (string | undefined)[]): void {
  if (CREW_BRANCH.test(branch) && !protectedBranches.includes(branch)) return;
  throw new Error(`The crew may not push to ${branch}, only to its own branches under dead-code/`);
}

async function askRemote(
  { worktrees, token }: PushOptions,
  { repo, branch }: PushTarget,
  what: string,
  args: (url: string) => string[],
): Promise<string> {
  const { code, out } = await worktrees.gitWithToken(repo, token, args);
  if (code === 0) return out;
  const hint = DENIED.test(out) ? ' (the permission "Contents: write" is probably missing from GITHUB_TOKEN)' : "";
  throw remoteError(`Could not ${what} ${branch} of ${repo}${hint}`, out);
}

async function remoteHead(options: PushOptions, target: PushTarget): Promise<string | null> {
  const ref = `refs/heads/${target.branch}`;
  const out = await askRemote(options, target, "look up", (url) => ["ls-remote", "--quiet", url, ref]);
  const line = out.split("\n").find((each) => each.endsWith(`\t${ref}`));
  return line?.split("\t")[0] ?? null;
}

const isOurs = (head: string, commit: string, last: Push | undefined) =>
  [commit, last?.pushed, last?.intended].includes(head);

/**
 * Puts a commit on a crew branch of the remote, and refuses if somebody else has changed that branch. The only place
 * that pushes. Safe to repeat, also after a kill at any point.
 */
export async function pushBranch(options: PushOptions, target: PushTarget): Promise<void> {
  const { repo, branch, commit, defaultBranch } = target;
  const { store } = options;
  assertCrewBranch(branch, [defaultBranch]);
  const head = await remoteHead(options, target);
  if (head !== null && !isOurs(head, commit, store.push(repo, branch))) {
    const found = `its head ${head.slice(0, SHORT)} is not what the crew pushed last`;
    throw new RefusedError(`Not pushing to ${branch} of ${repo}: ${found}, so somebody else has changed it`);
  }
  if (head !== commit) {
    store.setPush(repo, branch, { pushed: head, intended: commit });
    // An empty commit in the lease means that the branch must not exist.
    const lease = `--force-with-lease=refs/heads/${branch}:${head ?? ""}`;
    const refspec = `${commit}:refs/heads/${branch}`;
    await askRemote(options, target, "push", (url) => ["push", "--quiet", lease, url, refspec]);
  }
  store.setPush(repo, branch, { pushed: commit, intended: commit });
}
