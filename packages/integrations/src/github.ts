import { Octokit } from "@octokit/rest";
import { z } from "zod";
import { type Access, type HttpOptions, httpError, limitedFetch, withoutToken } from "./http.ts";
import { type PushOptions, assertCrewBranch, pushBranch } from "./push.ts";
import { type RepoConfig, configOf } from "./repos.ts";
import { InfraError, type Integrations, type PullRequest } from "./types.ts";
import type { Worktrees } from "./worktree.ts";

const MAX_TITLE = 200;
const TOKEN_NAME = "GITHUB_TOKEN";
const READ_CODE = "Contents: read";
const READ_PRS = "Pull requests: read";
const WRITE_PRS = "Pull requests: write";

const READY = `mutation ($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}`;

export interface GitHubOptions extends HttpOptions {
  worktrees: Worktrees;
  /** The only repositories that are read or written. */
  repos: readonly RepoConfig[];
  /** Where pushes are noted. */
  store: PushOptions["store"];
  token: string;
  apiUrl?: string;
}

/** The newest commit of a pull request. */
export interface PullHead {
  commit: string;
  /** When anything about the pull request last changed, so not before this commit was pushed. */
  changedAt: string;
}

export interface GitHub
  extends Pick<Integrations, "findPr" | "openPr" | "pullRequest" | "markReady" | "headOfMain"> {
  headOfPr: (repo: string, number: number) => Promise<PullHead>;
  /** What repos.json lists. */
  listRepos: () => readonly RepoConfig[];
  listBranches: (repo: string) => Promise<string[]>;
  /** Whether the owner of the token may push, if GitHub says so. The token itself may allow less. */
  mayPush: (repo: string) => Promise<boolean | undefined>;
}

const HeaderValues = z.record(z.string(), z.union([z.string(), z.number()]).transform(String).optional().catch(undefined));
/** Octokit's error for a status of 400 or more, and with status 500 for a request that got no answer. */
const StatusError = z.object({
  message: z.string(),
  status: z.number(),
  response: z.object({ headers: HeaderValues }).optional(),
});
/** GraphQL answers with status 200 also when it fails. */
const GraphQlError = z.object({
  message: z.string(),
  headers: HeaderValues,
  errors: z.array(z.object({ type: z.string().optional() })),
});
const GRAPHQL_STATUS: Record<string, number> = { RATE_LIMITED: 429, FORBIDDEN: 403 };

function headersOf(values: z.infer<typeof HeaderValues> = {}): Headers {
  return new Headers(Object.entries(values).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])));
}

/** Without the original error as its cause, because that holds the whole request. */
function readableError(error: unknown, task: string, access: Access): unknown {
  const graphQl = GraphQlError.safeParse(error).data;
  if (graphQl) {
    const status = graphQl.errors.map(({ type = "" }) => GRAPHQL_STATUS[type]).find((each) => each !== undefined) ?? 200;
    return httpError({ task, status, text: graphQl.message, headers: headersOf(graphQl.headers) }, access);
  }
  const http = StatusError.safeParse(error).data;
  if (!http) return error;
  const { status, message: text, response } = http;
  // A pull request made just before a kill may not be in the list yet. The next try finds it there.
  if (status === 422 && /pull request already exists/i.test(text)) {
    return new InfraError(`${task} failed: ${withoutToken(text, access.token)}`);
  }
  return httpError({ task, status, text, headers: headersOf(response?.headers) }, access);
}

const isSame = (one: string | undefined, other: string) => one?.toLowerCase() === other.toLowerCase();

/** GitHub forwards an old name to the new one, which is a repository that nobody allowed. */
function assertSameRepo(repo: string, actual: string): void {
  if (isSame(actual, repo)) return;
  throw new Error(`GitHub answered for ${actual} when asked for ${repo}. Correct its name in repos.json`);
}

interface FoundPull {
  number: number;
  html_url: string;
  state: string;
  merged_at: string | null;
}

function pullRequestOf({ number, html_url: url, state, merged_at }: FoundPull): PullRequest {
  if (merged_at !== null) return { number, url, state: "merged" };
  return { number, url, state: state === "open" ? "open" : "closed" };
}

/** GitHub as the crew uses it: only the repositories of repos.json, only drafts, and only its own branches. */
export function createGitHub(options: GitHubOptions): GitHub {
  const { worktrees, repos, store, token, apiUrl } = options;
  if (token.trim() === "") throw new Error(`${TOKEN_NAME} is not set`);
  const quiet = () => {};
  // Octokit would otherwise print every failed request, and the log holds stored events only.
  const log = { debug: quiet, info: quiet, warn: quiet, error: quiet };
  const { rest, graphql, paginate } = new Octokit({
    auth: token,
    log,
    request: { fetch: limitedFetch({ signal: worktrees.signal, ...options }), log },
    ...(apiUrl !== undefined && { baseUrl: apiUrl }),
  });

  async function ask<T>(task: string, permission: string, request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      throw readableError(error, `GitHub: ${task}`, { tokenName: TOKEN_NAME, permission, token });
    }
  }

  function locate(repo: string): { config: RepoConfig; at: { owner: string; repo: string } } {
    const config = configOf(repos, repo);
    const [owner = "", name = ""] = repo.split("/");
    return { config, at: { owner, repo: name } };
  }

  async function getRepo(repo: string) {
    const { at } = locate(repo);
    const { data } = await ask(`reading ${repo}`, "Metadata: read", () => rest.repos.get(at));
    assertSameRepo(repo, data.full_name);
    return data;
  }

  async function getPull(repo: string, number: number) {
    const { at } = locate(repo);
    const task = `reading pull request #${number} of ${repo}`;
    const { data } = await ask(task, READ_PRS, () => rest.pulls.get({ ...at, pull_number: number }));
    assertSameRepo(repo, data.base.repo.full_name);
    return data;
  }

  async function findPr(repo: string, branch: string): Promise<PullRequest | undefined> {
    const { at } = locate(repo);
    const query = { ...at, head: `${at.owner}:${branch}`, state: "all", per_page: 100 } as const;
    const task = `looking for the pull request of ${branch} in ${repo}`;
    const { data } = await ask(task, READ_PRS, () => rest.pulls.list(query));
    // Newest first. GitHub gives null when the repository of the branch was deleted, whatever the type says.
    const nameOf = (from: { full_name: string } | null) => from?.full_name;
    const found = data.filter(({ head }) => head.ref === branch && isSame(nameOf(head.repo), repo));
    const pull = found.find(({ state }) => state === "open") ?? found[0];
    return pull && pullRequestOf(pull);
  }

  return {
    findPr,

    async openPr(repo, { branch, commit }, body) {
      const { config, at } = locate(repo);
      assertCrewBranch(branch, [config.branch]);
      const existing = await findPr(repo, branch);
      if (existing) return existing;
      const { default_branch: defaultBranch } = await getRepo(repo);
      await pushBranch({ worktrees, store, token }, { repo, branch, commit, defaultBranch });
      const title = (await worktrees.subjectOf(repo, commit)).slice(0, MAX_TITLE);
      const base = config.branch ?? defaultBranch;
      const draft = { ...at, title, body, head: `${at.owner}:${branch}`, base, draft: true };
      const { data } = await ask(`opening a pull request in ${repo}`, WRITE_PRS, () => rest.pulls.create(draft));
      return pullRequestOf(data);
    },

    async pullRequest(repo, number) {
      return pullRequestOf(await getPull(repo, number));
    },

    async markReady(repo, number) {
      const { draft, state, node_id: id } = await getPull(repo, number);
      if (!draft || state !== "open") return;
      await ask(`marking pull request #${number} of ${repo} as ready`, WRITE_PRS, () => graphql(READY, { id }));
    },

    async headOfMain(repo) {
      const { config, at } = locate(repo);
      const branch = config.branch ?? (await getRepo(repo)).default_branch;
      const task = `reading the branch ${branch} of ${repo}`;
      const { data } = await ask(task, READ_CODE, () => rest.repos.getBranch({ ...at, branch }));
      return data.commit.sha;
    },

    async headOfPr(repo, number) {
      const { head, updated_at: changedAt } = await getPull(repo, number);
      return { commit: head.sha, changedAt };
    },

    listRepos: () => repos,

    async mayPush(repo) {
      return (await getRepo(repo)).permissions?.push;
    },

    async listBranches(repo) {
      const { at } = locate(repo);
      const query = { ...at, per_page: 100 };
      const task = `listing the branches of ${repo}`;
      const branches = await ask(task, READ_CODE, () => paginate(rest.repos.listBranches, query));
      return branches.map(({ name }) => name);
    },
  };
}
