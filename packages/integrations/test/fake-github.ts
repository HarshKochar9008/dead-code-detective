import { type HttpServer, type Reply, type Request, serve } from "./http-server.ts";
import { repo } from "./helpers.ts";

export interface FakePull {
  number: number;
  node_id: string;
  html_url: string;
  title: string;
  body: string;
  state: "open" | "closed";
  merged_at: string | null;
  draft: boolean;
  updated_at: string;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
}

export interface FakeGitHub extends HttpServer {
  pulls: FakePull[];
  defaultBranch: string;
  /** What GitHub calls the repository now. */
  fullName: string;
  branches: { name: string; commit: { sha: string } }[];
  /** Adds a pull request that somebody opened. */
  addPull(pull: Partial<FakePull>): FakePull;
  /** The paths of the requests that changed something. */
  writes(): string[];
}

const API = `/repos/${repo}`;
const PER_PAGE = 2;

interface NewPull {
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
}

function listPulls({ pulls }: FakeGitHub, { query }: Request): Reply {
  const state = query.get("state") ?? "open";
  const branch = query.get("head")?.split(":")[1];
  const found = pulls.filter((pull) => (state === "all" || pull.state === state) && pull.head.ref === branch);
  return { body: found.toReversed() };
}

function listBranches({ url, branches }: FakeGitHub, { path, query }: Request): Reply {
  const page = Number(query.get("page") ?? "1");
  const hasNext = branches.length > page * PER_PAGE;
  return {
    body: branches.slice((page - 1) * PER_PAGE, page * PER_PAGE),
    headers: hasNext ? { link: `<${url}${path}?page=${page + 1}>; rel="next"` } : {},
  };
}

function markReady({ pulls }: FakeGitHub, { body }: Request): Reply {
  const { query, variables } = body as { query: string; variables: { id: string } };
  const pull = pulls.find(({ node_id }) => node_id === variables.id);
  if (!pull || !query.includes("markPullRequestReadyForReview")) {
    return { body: { data: null, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] } };
  }
  pull.draft = false;
  return { body: { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } } };
}

function createPull(github: FakeGitHub, { body }: Request): Reply {
  const { title, body: text, head, base, draft } = body as NewPull;
  const ref = head.split(":").at(-1) ?? "";
  const pull = github.addPull({ title, body: text, draft, base: { ref: base, repo: { full_name: github.fullName } } });
  pull.head.ref = ref;
  return { status: 201, body: pull };
}

function answer(github: FakeGitHub, request: Request): Reply | undefined {
  const { method, path } = request;
  if (method === "POST" && path === "/graphql") return markReady(github, request);
  if (path === `${API}/pulls`) return method === "POST" ? createPull(github, request) : listPulls(github, request);
  if (method !== "GET") return undefined;
  if (path === API) return { body: { full_name: github.fullName, default_branch: github.defaultBranch } };
  if (path === `${API}/branches`) return listBranches(github, request);
  const branch = github.branches.find(({ name }) => path === `${API}/branches/${name}`);
  const pull = github.pulls.find(({ number }) => path === `${API}/pulls/${number}`);
  const body = branch ?? pull;
  return body && { body };
}

/** As much of GitHub's API as the crew uses, for one repository. */
export async function fakeGitHub(): Promise<FakeGitHub> {
  const server = await serve((request) => answer(github, request));
  const github: FakeGitHub = Object.assign(server, {
    pulls: [],
    defaultBranch: "main",
    fullName: repo,
    branches: [],
    addPull(this: FakeGitHub, pull: Partial<FakePull>): FakePull {
      const number = this.pulls.length + 1;
      const added: FakePull = {
        number,
        node_id: `PR_${number}`,
        html_url: `https://github.com/${repo}/pull/${number}`,
        title: "",
        body: "",
        state: "open",
        merged_at: null,
        draft: true,
        updated_at: "2026-12-17T18:30:00Z",
        head: { ref: "dead-code/x", sha: "a".repeat(40), repo: { full_name: repo } },
        base: { ref: "main", repo: { full_name: repo } },
        ...pull,
      };
      this.pulls.push(added);
      return added;
    },
    writes(this: FakeGitHub): string[] {
      return this.requests.filter(({ method }) => method !== "GET").map(({ path }) => path);
    },
  });
  return github;
}
