import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import type { Patch } from "@dcd/contracts";
import { type Store, openStore } from "@dcd/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfraError, RefusedError, type RepoConfig, Worktrees, createGitHub, pushBranch } from "../src/index.ts";
import { type FakeGitHub, fakeGitHub } from "./fake-github.ts";
import { type Remote, git, makeRemote, repo, tempDir } from "./helpers.ts";
import type { Reply } from "./http-server.ts";

const TOKEN = "github-secret-token";
const BRANCH = "dead-code/0123456789ab-1234567";
const SUBJECT = "Remove unused export dead from src/a.ts";

let dir: string;
let remove: () => void;
let remote: Remote;
let base: string;
let store: Store;
let github: FakeGitHub;

beforeEach(async () => {
  ({ dir, remove } = tempDir());
  remote = makeRemote(dir);
  base = remote.push({ "a.txt": "one\n" });
  store = openStore(join(dir, "data"));
  github = await fakeGitHub();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await github.close();
  store.close();
  remove();
});

interface Given {
  config?: RepoConfig;
  cloneUrl?: () => string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const worktrees = ({ config = { repo }, cloneUrl = () => remote.url }: Given = {}) =>
  new Worktrees({ workDir: join(dir, "cache"), repos: [config], cloneUrl });

/** A second call gives what a restarted crew would have: the same folders, new objects. */
const open = (given: Given = {}) => {
  const { config = { repo }, timeoutMs, signal } = given;
  return createGitHub({
    worktrees: worktrees(given),
    repos: [config],
    store,
    token: TOKEN,
    apiUrl: github.url,
    ...(timeoutMs !== undefined && { timeoutMs }),
    ...(signal && { signal }),
  });
};

/** Commits in the clone, as the Cleaner does, without pushing. */
async function makePatch(text: string, branch = BRANCH): Promise<Patch> {
  const tree = await worktrees().freshWorktree(repo, base, "cleaner");
  writeFileSync(join(tree, "a.txt"), text);
  git(tree, "commit", "-q", "-a", "-m", `${SUBJECT}\n\nMore about it`);
  const commit = git(tree, "rev-parse", "HEAD");
  return {
    unitKey: "0123456789ab",
    branch,
    baseCommit: base,
    commit,
    files: ["a.txt"],
    diff: "",
    added: 0,
    removed: 1,
    tirionSession: "s",
    vortex: "clean",
  };
}

const remoteHead = (branch = BRANCH) => git(remote.url, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);

/** A commit by somebody else on a branch of the remote. */
function pushAsPerson(branch = BRANCH): string {
  const work = join(dir, "work");
  git(work, "commit", "-q", "--allow-empty", "-m", "by a person");
  git(work, "push", "-q", "--force", remote.url, `HEAD:refs/heads/${branch}`);
  return git(work, "rev-parse", "HEAD");
}

const failureOf = (work: Promise<unknown>) => work.then(String, (error: unknown) => error as Error);

it.each([
  [{ push: true }, true],
  [{ push: false }, false],
  [undefined, undefined],
])("says what GitHub says about pushing, as in %j", async (permissions, expected) => {
  github.override = () => ({ body: { full_name: repo, default_branch: "main", permissions } });
  expect(await open().mayPush(repo)).toBe(expected);
  expect(github.writes()).toEqual([]);
});

describe("openPr", () => {
  it("pushes the branch and opens one draft, with the evidence, however often it is called", async () => {
    const patch = await makePatch("two\n");
    const pr = await open().openPr(repo, patch, "## Findings\n\nthe evidence");
    expect(pr).toEqual({ number: 1, url: `https://github.com/${repo}/pull/1`, state: "open" });
    expect(await open().openPr(repo, patch, "again")).toEqual(pr);

    expect(github.pulls).toHaveLength(1);
    expect(github.pulls[0]).toMatchObject({ title: SUBJECT, body: "## Findings\n\nthe evidence", draft: true });
    expect(github.pulls[0]).toMatchObject({ head: { ref: BRANCH }, base: { ref: "main" } });
    expect(remoteHead()).toBe(patch.commit);
    expect(remoteHead("main")).toBe(base);
    expect(store.push(repo, BRANCH)).toEqual({ pushed: patch.commit, intended: patch.commit });
  });

  it("opens it in a fork itself, from its own branch", async () => {
    github.override = ({ path, method }) =>
      method === "GET" && path === `/repos/${repo}`
        ? { body: { full_name: repo, default_branch: "main", fork: true, parent: { full_name: "upstream/app" } } }
        : undefined;
    await open().openPr(repo, await makePatch("two\n"), "body");
    expect(github.writes()).toEqual([`/repos/${repo}/pulls`]);
    expect(github.requests.at(-1)?.body).toMatchObject({ head: `owner:${BRANCH}`, base: "main" });
    expect(github.requests.some(({ path }) => path.includes("upstream"))).toBe(false);
  });

  it("opens it against the branch in repos.json", async () => {
    await open({ config: { repo, branch: "release/1.x" } }).openPr(repo, await makePatch("two\n"), "body");
    expect(github.pulls[0]?.base.ref).toBe("release/1.x");
  });

  it.each([
    ["closed", null],
    ["merged", "2026-12-17T19:00:00Z"],
  ])("gives one that was %s, and changes nothing", async (state, merged_at) => {
    github.addPull({ state: "closed", merged_at, head: { ref: BRANCH, sha: base, repo: { full_name: repo } } });
    expect(await open().openPr(repo, await makePatch("two\n"), "body")).toMatchObject({ number: 1, state });
    expect(github.writes()).toEqual([]);
    expect(remoteHead()).toBe("");
  });

  it("finds one that GitHub's list did not show yet when it is tried again", async () => {
    const message = `Validation Failed: {"message":"A pull request already exists for owner:${BRANCH}."}`;
    github.override = ({ method }) => (method === "POST" ? { status: 422, body: { message } } : undefined);
    const patch = await makePatch("two\n");
    expect(await failureOf(open().openPr(repo, patch, "body"))).toBeInstanceOf(InfraError);
  });

  it("refuses a repository that now has another name", async () => {
    github.fullName = "somebody/else";
    await expect(open().openPr(repo, await makePatch("two\n"), "body")).rejects.toThrow(/somebody\/else.*repos\.json/);
    expect(github.writes()).toEqual([]);
    expect(remoteHead()).toBe("");
  });
});

describe("the remote branch", () => {
  it("is left alone when a person has pushed to it", async () => {
    const patch = await makePatch("two\n");
    github.override = ({ method }) => (method === "POST" ? { status: 500 } : undefined);
    await expect(open().openPr(repo, patch, "body")).rejects.toThrow(InfraError);
    github.override = () => undefined;
    const theirs = pushAsPerson();

    const error = await failureOf(open().openPr(repo, patch, "body"));
    expect(error).toBeInstanceOf(RefusedError);
    expect(String(error)).toMatch(new RegExp(`${BRANCH}.*${theirs.slice(0, 7)}`));
    expect(remoteHead()).toBe(theirs);
    expect(github.pulls).toEqual([]);
  });

  it("is left alone when the crew never pushed to it", async () => {
    const patch = await makePatch("two\n");
    const theirs = pushAsPerson();
    expect(await failureOf(open().openPr(repo, patch, "body"))).toBeInstanceOf(RefusedError);
    expect(remoteHead()).toBe(theirs);
  });

  it("is not overwritten when a person pushes just before the crew does", async () => {
    const patch = await makePatch("two\n");
    let calls = 0;
    let theirs = "";
    const cloneUrl = () => {
      calls++;
      if (calls === 2) theirs = pushAsPerson();
      return remote.url;
    };
    expect(await failureOf(open({ cloneUrl }).openPr(repo, patch, "body"))).toBeInstanceOf(InfraError);
    expect(theirs).not.toBe("");
    expect(remoteHead()).toBe(theirs);
    expect(await failureOf(open().openPr(repo, patch, "body"))).toBeInstanceOf(RefusedError);
    expect(remoteHead()).toBe(theirs);
  });

  it("is still ours after a kill between the push and saving that it was pushed", async () => {
    const first = await makePatch("two\n");
    const setPush = store.setPush.bind(store);
    const spy = vi.spyOn(store, "setPush").mockImplementationOnce(setPush);
    spy.mockImplementationOnce(() => {
      throw new Error("killed");
    });
    await expect(open().openPr(repo, first, "body")).rejects.toThrow("killed");
    expect(remoteHead()).toBe(first.commit);

    const second = await makePatch("three\n");
    await open().openPr(repo, second, "body");
    expect(remoteHead()).toBe(second.commit);
  });

  it("is still ours after a push that never happened", async () => {
    const target = { repo, branch: BRANCH, defaultBranch: "main" };
    const first = await makePatch("two\n");
    const second = await makePatch("three\n");
    const third = await makePatch("four\n");
    await pushBranch({ worktrees: worktrees(), store, token: TOKEN }, { ...target, commit: first.commit });
    let calls = 0;
    const cloneUrl = () => (++calls === 2 ? "http://127.0.0.1:1/x.git" : remote.url);
    const failed = pushBranch({ worktrees: worktrees({ cloneUrl }), store, token: TOKEN }, { ...target, commit: second.commit });
    expect(await failureOf(failed)).toBeInstanceOf(InfraError);
    expect(store.push(repo, BRANCH)).toEqual({ pushed: first.commit, intended: second.commit });

    await pushBranch({ worktrees: worktrees(), store, token: TOKEN }, { ...target, commit: third.commit });
    expect(remoteHead()).toBe(third.commit);
  });
});

describe("the push guard", () => {
  const push = (branch: string, defaultBranch = "main") =>
    pushBranch({ worktrees: worktrees(), store, token: TOKEN }, { repo, branch, commit: base, defaultBranch });

  it.each(["main", "feature/x", "x/dead-code/y", "dead-code", "dead-code/", "dead-code/../main", "dead-code/a:main", "refs/heads/dead-code/a"])(
    "refuses %s before any network call",
    async (branch) => {
      const cloneUrl = vi.fn(() => remote.url);
      await expect(push(branch)).rejects.toThrow(/may not push/);
      await expect(open({ cloneUrl }).openPr(repo, await makePatch("two\n", branch), "body")).rejects.toThrow(/may not push/);
      expect(github.requests).toEqual([]);
      expect(cloneUrl).not.toHaveBeenCalled();
      expect(store.push(repo, branch)).toBeUndefined();
    },
  );

  it("refuses the default branch even when its name starts like one of ours", async () => {
    await expect(push(BRANCH, BRANCH)).rejects.toThrow(/may not push/);
    github.defaultBranch = BRANCH;
    const patch = await makePatch("two\n");
    await expect(open().openPr(repo, patch, "body")).rejects.toThrow(/may not push/);
    // GitHub's default branch counts too when repos.json names another one.
    await expect(open({ config: { repo, branch: "main" } }).openPr(repo, patch, "body")).rejects.toThrow(/may not push/);
    expect(remoteHead()).toBe("");
    expect(github.writes()).toEqual([]);
  });

  it("refuses a repository that is not in repos.json, in every function", async () => {
    const other = "owner/other";
    const { openPr, findPr, pullRequest, markReady, headOfMain, headOfPr, listBranches } = open();
    const patch = await makePatch("two\n");
    const calls = [
      () => openPr(other, patch, "body"),
      () => findPr(other, BRANCH),
      () => pullRequest(other, 1),
      () => markReady(other, 1),
      () => headOfMain(other),
      () => headOfPr(other, 1),
      () => listBranches(other),
      () => pushBranch({ worktrees: worktrees(), store, token: TOKEN }, { repo: other, branch: BRANCH, commit: base, defaultBranch: "main" }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow(/not listed in repos.json/);
    expect(github.requests).toEqual([]);
  });
});

describe("the token", () => {
  /** Puts a git on PATH that writes down how it was called, and then does the work. */
  function spyOnGit(): () => { args: string; token: string }[] {
    const log = join(dir, "git.log");
    const real = (process.env.PATH ?? "").split(":").map((folder) => join(folder, "git")).find((file) => existsSync(file));
    const script = `#!/bin/sh\nprintf '%s\\t%s\\n' "$*" "$(env | grep -c '${TOKEN}')" >> '${log}'\nexec '${real}' "$@"\n`;
    writeFileSync(join(dir, "git"), script, { mode: 0o755 });
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    return () =>
      readFileSync(log, "utf8").trim().split("\n").map((line) => {
        const [args = "", token = ""] = line.split("\t");
        return { args, token };
      });
  }

  it("is only in the environment of the git that talks to GitHub, and nowhere else", async () => {
    const patch = await makePatch("two\n");
    const calls = spyOnGit();
    await open().openPr(repo, patch, "body");
    expect(calls().map(({ args }) => args).join("\n")).not.toContain(TOKEN);
    const withToken = calls().filter(({ token }) => token !== "0").map(({ args }) => args);
    expect(withToken).toHaveLength(2);
    expect(withToken[0]).toContain("ls-remote");
    expect(withToken[1]).toContain(`push --quiet --force-with-lease=refs/heads/${BRANCH}:`);
    // Status 1 means that nothing was found.
    const search = () => git(dir, "grep", "--no-index", "--quiet", TOKEN, "--", "cache", "data");
    expect(search).toThrow(expect.objectContaining({ status: 1 }));
    expect(process.env).not.toHaveProperty("DCD_GIT_TOKEN");
  });

  it("is given to the remote as a password, and is not in the error", async () => {
    const asked: (string | undefined)[] = [];
    github.override = ({ path, authorization }) => {
      if (!path.startsWith("/git/")) return undefined;
      asked.push(authorization);
      return authorization ? { status: 403 } : { status: 401, headers: { "www-authenticate": 'Basic realm="GitHub"' } };
    };
    const patch = await makePatch("two\n");
    const error = await failureOf(open({ cloneUrl: () => `${github.url}/git/app.git` }).openPr(repo, patch, "body"));
    const login = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    expect(asked).toEqual([undefined, `Basic ${login}`]);
    expect(error).not.toBeInstanceOf(InfraError);
    expect(String(error)).toMatch(/"Contents: write".*403/s);
    expect(inspect(error, { depth: 9 })).not.toContain(TOKEN);
  });

  it.each([
    [401, false],
    [404, false],
    [429, true],
    [503, true],
  ])("of a git that gets %i gives an InfraError: %s", async (status, isInfra) => {
    const headers = { "www-authenticate": 'Basic realm="GitHub"' };
    github.override = ({ path }) => (path.startsWith("/git/") ? { status, headers } : undefined);
    const patch = await makePatch("two\n");
    const error = await failureOf(open({ cloneUrl: () => `${github.url}/git/app.git` }).openPr(repo, patch, "body"));
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof InfraError).toBe(isInfra);
  });

  it("never meets a setting that a target left in its clone", async () => {
    const patch = await makePatch("two\n");
    const mirror = join(dir, "cache", "repos", `${repo}.git`);
    git(mirror, "config", "url.http://127.0.0.1:1/stolen.insteadOf", remote.url);
    git(mirror, "config", "log.showSignature", "true");
    await open().openPr(repo, patch, "body");
    expect(remoteHead()).toBe(patch.commit);
    expect(github.pulls[0]?.title).toBe(SUBJECT);
  });

  it("must be there", () => {
    const make = () => createGitHub({ worktrees: worktrees(), repos: [{ repo }], store, token: " " });
    expect(make).toThrow(/GITHUB_TOKEN/);
  });
});

it("gives a push that the remote rejects as a normal error", async () => {
  writeFileSync(join(remote.url, "hooks", "pre-receive"), "#!/bin/sh\necho not allowed\nexit 1\n", { mode: 0o755 });
  const error = await failureOf(open().openPr(repo, await makePatch("two\n"), "body"));
  expect(error).not.toBeInstanceOf(InfraError);
  expect(String(error)).toMatch(/not allowed/);
  expect(github.writes()).toEqual([]);
});

describe("findPr", () => {
  const head = (over: object = {}) => ({ ref: BRANCH, sha: base, repo: { full_name: repo }, ...over });

  it("gives undefined when the branch has none, or only one from another repository", async () => {
    expect(await open().findPr(repo, BRANCH)).toBeUndefined();
    github.addPull({ head: head({ repo: { full_name: "stranger/app" } }) });
    github.addPull({ head: head({ repo: null }) });
    expect(await open().findPr(repo, BRANCH)).toBeUndefined();
  });

  it("prefers an open one, and otherwise gives the newest", async () => {
    github.addPull({ state: "closed", head: head() });
    github.addPull({ state: "closed", merged_at: "2026-12-17T19:00:00Z", head: head() });
    expect(await open().findPr(repo, BRANCH)).toMatchObject({ number: 2, state: "merged" });
    github.addPull({ head: head({ repo: { full_name: repo.toUpperCase() } }) });
    github.addPull({ state: "closed", head: head() });
    expect(await open().findPr(repo, BRANCH)).toMatchObject({ number: 3, state: "open" });
  });
});

describe("pullRequest", () => {
  it.each([
    ["open", { state: "open" }],
    ["closed", { state: "closed" }],
    ["merged", { state: "closed", merged_at: "2026-12-17T19:00:00Z" }],
  ] as const)("says that it is %s", async (state, given) => {
    const { number, html_url: url } = github.addPull(given);
    expect(await open().pullRequest(repo, number)).toEqual({ number, url, state });
  });
});

describe("markReady", () => {
  it("takes a draft out of draft, once", async () => {
    const pull = github.addPull({});
    await open().markReady(repo, pull.number);
    expect(pull.draft).toBe(false);
    await open().markReady(repo, pull.number);
    expect(github.writes()).toEqual(["/graphql"]);
  });

  it.each([{ draft: false }, { state: "closed" as const }])("does nothing to one that is %j", async (given) => {
    const pull = github.addPull(given);
    await open().markReady(repo, pull.number);
    expect(github.writes()).toEqual([]);
  });

  it("refuses one that belongs to another repository", async () => {
    const pull = github.addPull({ base: { ref: "main", repo: { full_name: "upstream/app" } } });
    await expect(open().markReady(repo, pull.number)).rejects.toThrow(/upstream\/app/);
    expect(github.writes()).toEqual([]);
  });

  it.each<[string, string, boolean]>([
    ["RATE_LIMITED", "API rate limit exceeded for user ID 1.", true],
    ["FORBIDDEN", "Resource not accessible by personal access token", false],
  ])("gives for the GraphQL error %s the right kind of error", async (type, message, isInfra) => {
    const pull = github.addPull({});
    github.override = ({ path }) => (path === "/graphql" ? { body: { data: null, errors: [{ type, message }] } } : undefined);
    const error = await failureOf(open().markReady(repo, pull.number));
    expect(error instanceof InfraError).toBe(isInfra);
    expect(String(error)).toContain(message);
    expect(String(error).includes('"Pull requests: write"')).toBe(!isInfra);
    expect(inspect(error, { depth: 9 })).not.toContain(TOKEN);
  });
});

describe("reading", () => {
  beforeEach(() => {
    const branch = (name: string, sha: string) => ({ name, commit: { sha } });
    github.branches = [branch("main", base), branch("release/1.x", "b".repeat(40)), branch(BRANCH, "c".repeat(40))];
  });

  it("gives the head of the default branch, or of the branch in repos.json", async () => {
    expect(await open().headOfMain(repo)).toBe(base);
    expect(await open({ config: { repo, branch: "release/1.x" } }).headOfMain(repo)).toBe("b".repeat(40));
  });

  it("gives the head of a pull request and when it last changed", async () => {
    const { number } = github.addPull({ updated_at: "2026-12-17T20:00:00Z" });
    expect(await open().headOfPr(repo, number)).toEqual({ commit: "a".repeat(40), changedAt: "2026-12-17T20:00:00Z" });
  });

  it("lists the repositories of repos.json, and every branch on every page", async () => {
    const config = { repo, sonarProject: "x" };
    expect(open({ config }).listRepos()).toEqual([config]);
    expect(await open().listBranches(repo)).toEqual(["main", "release/1.x", BRANCH]);
  });
});

describe("failing", () => {
  it.each<[string, Reply]>([
    ["a rate limit", { status: 403, headers: { "x-ratelimit-remaining": "0" }, body: { message: "Forbidden" } }],
    ["a secondary rate limit", { status: 403, body: { message: "You have exceeded a secondary rate limit" } }],
    ["a 403 that says when to retry", { status: 403, headers: { "retry-after": "60" } }],
    ["429", { status: 429 }],
    ["500", { status: 500 }],
    ["502 with a page", { status: 502, headers: { "content-type": "text/html" }, body: "<html>" }],
    ["a closed connection", { hangUp: true }],
    ["no answer in time", { hang: true }],
  ])("is an InfraError for %s", async (_kind, reply) => {
    github.override = () => reply;
    const log = vi.spyOn(console, "error");
    const error = await failureOf(open({ timeoutMs: 300 }).headOfMain(repo));
    expect(error).toBeInstanceOf(InfraError);
    expect(inspect(error, { depth: 9 })).not.toContain(TOKEN);
    expect(log).not.toHaveBeenCalled();
  });

  it("is an InfraError when the crew is stopped", async () => {
    expect(await failureOf(open({ signal: AbortSignal.abort() }).headOfMain(repo))).toBeInstanceOf(InfraError);
  });

  it.each([
    [401, /GITHUB_TOKEN/],
    [403, /"Metadata: read".*GITHUB_TOKEN/],
    [404, /status 404/],
  ])("is a normal error for %i", async (status, message) => {
    const headers = { "x-ratelimit-remaining": "4000" };
    github.override = () => ({ status, headers, body: { message: "no" } });
    const error = await failureOf(open().headOfMain(repo));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InfraError);
    expect(String(error)).toMatch(message);
    expect(inspect(error, { depth: 9 })).not.toContain(TOKEN);
  });

  it("names the permission that a new pull request needs", async () => {
    github.override = ({ method }) => (method === "POST" ? { status: 403, body: { message: "Resource not accessible" } } : undefined);
    await expect(open().openPr(repo, await makePatch("two\n"), "body")).rejects.toThrow(/"Pull requests: write"/);
  });
});
