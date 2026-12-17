import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfraError, Worktrees, readRepos } from "../src/index.ts";
import { type Remote, git, isRunning, makeRemote, repo, tempDir, write } from "./helpers.ts";

let dir: string;
let workDir: string;
let remove: () => void;
let remote: Remote;
let commit: string;

beforeEach(() => {
  ({ dir, remove } = tempDir());
  workDir = join(dir, "cache");
  remote = makeRemote(dir);
  commit = remote.push({ "a.txt": "one\n", ".gitignore": "ignored\n" });
});

afterEach(() => remove());

/** A second call gives what a restarted crew would have: the same folder, a new object. */
const open = (cloneUrl: (repo: string) => string = () => remote.url) =>
  new Worktrees({ workDir, repos: [{ repo }], cloneUrl });

const mirror = () => join(workDir, "repos", `${repo}.git`);
const status = (tree: string) => git(tree, "status", "--porcelain", "--ignored");

describe("freshWorktree", () => {
  it("checks out the commit, detached, and gives a clean tree each time", async () => {
    const trees = open();
    const tree = await trees.freshWorktree(repo, commit, "unit-1");
    expect(tree).toBe(join(workDir, "worktrees", "unit-1"));
    write(tree, { "a.txt": "changed\n", "new.txt": "x", ignored: "x" });
    git(tree, "checkout", "-q", "-b", "other");

    expect(await trees.freshWorktree(repo, commit, "unit-1")).toBe(tree);
    expect(status(tree)).toBe("");
    expect(new Set(readdirSync(tree))).toEqual(new Set([".git", ".gitignore", "a.txt"]));
    expect(git(tree, "rev-parse", "HEAD")).toBe(commit);
    expect(git(tree, "branch", "--show-current")).toBe("");
  });

  it("fetches a commit that was pushed later, and keeps the branches that the crew made", async () => {
    const tree = await open().freshWorktree(repo, commit, "unit-1");
    git(tree, "checkout", "-q", "-b", "dead-code/x");
    git(tree, "commit", "-q", "--allow-empty", "-m", "patch");
    const patched = git(tree, "rev-parse", "HEAD");
    const later = remote.push({ "a.txt": "two\n" });

    const next = await open().freshWorktree(repo, later, "unit-2");
    expect(readFileSync(join(next, "a.txt"), "utf8")).toBe("two\n");
    expect(git(next, "rev-parse", "dead-code/x")).toBe(patched);
    await open().freshWorktree(repo, patched, "unit-3");
  });

  it("does not need the remote for a commit it has", async () => {
    await open().freshWorktree(repo, commit, "unit-1");
    rmSync(remote.url, { recursive: true });
    await expect(open().freshWorktree(repo, commit, "unit-1")).resolves.toContain("unit-1");
  });

  it("uses one name for two repositories in turn", async () => {
    const other = "owner/other";
    const trees = new Worktrees({ workDir, repos: [{ repo }, { repo: other }], cloneUrl: () => remote.url });
    for (const each of [repo, other, repo]) {
      expect(status(await trees.freshWorktree(each, commit, "same"))).toBe("");
    }
  });

  it("never runs a hook of the clone", async () => {
    await open().freshWorktree(repo, commit, "unit-1");
    const marker = join(dir, "hook-ran");
    const hooks = join(dir, "hooks");
    mkdirSync(hooks);
    writeFileSync(join(hooks, "post-checkout"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    // As husky does in the install of a target, which shares its configuration with the clone.
    git(mirror(), "config", "core.hooksPath", hooks);
    const tree = await open().freshWorktree(repo, commit, "unit-1");
    expect(existsSync(marker)).toBe(false);
    git(tree, "checkout", "-q", "--detach");
    expect(existsSync(marker)).toBe(true);
  });
});

describe("what a killed run left", () => {
  const registration = () => join(mirror(), "worktrees", "unit-1");

  it.each<[string, (tree: string) => void]>([
    ["an index.lock", () => writeFileSync(join(registration(), "index.lock"), "")],
    ["a locked registration", () => writeFileSync(join(registration(), "locked"), "initializing")],
    ["a registration without its folder", (tree) => rmSync(tree, { recursive: true })],
    ["a half-made registration", () => rmSync(join(registration(), "gitdir"))],
    ["a folder without its registration", () => rmSync(registration(), { recursive: true })],
    ["a lock on the branches of the clone", () => writeFileSync(join(mirror(), "packed-refs.lock"), "")],
    ["a half-made clone", () => rmSync(join(mirror(), "HEAD"))],
  ])("%s is no obstacle", async (_kind, damage) => {
    damage(await open().freshWorktree(repo, commit, "unit-1"));
    const later = remote.push({ "a.txt": "two\n" });
    git(remote.url, "branch", "topic", commit);
    const tree = await open().freshWorktree(repo, later, "unit-1");
    expect(status(tree)).toBe("");
    expect(git(tree, "rev-parse", "HEAD")).toBe(later);
    expect(readdirSync(join(mirror(), "worktrees"))).toEqual(["unit-1"]);
  });

  it("is also a process, which is ended before its folder is made again", async () => {
    const trees = open();
    const tree = await trees.freshWorktree(repo, commit, "unit-1");
    const orphan = spawn("sleep", ["60"], { cwd: tree, env: { PATH: process.env.PATH, HOME: trees.homeOf("unit-1") } });
    await vi.waitFor(() => expect(isRunning(orphan.pid ?? 0)).toBe(true));
    await open().freshWorktree(repo, commit, "unit-1");
    expect(isRunning(orphan.pid ?? 0)).toBe(false);
  });

  it("is also a process with the user's home, unless the user started it", async () => {
    const tree = await open().freshWorktree(repo, commit, "unit-1");
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    const ours = spawn("sleep", ["60"], { cwd: tree, env: { ...env, CI: "1" } });
    const elsewhere = spawn("sleep", ["60"], { cwd: dir, env: { ...env, CI: "1" } });
    const theirs = spawn("sleep", ["60"], { cwd: tree, env });
    await vi.waitFor(() => [ours, elsewhere, theirs].forEach(({ pid }) => expect(isRunning(pid ?? 0)).toBe(true)));
    await open().freshWorktree(repo, commit, "unit-1");
    expect([ours, elsewhere, theirs].map(({ pid }) => isRunning(pid ?? 0))).toEqual([false, true, true]);
    for (const child of [elsewhere, theirs]) child.kill("SIGKILL");
  });
});

it("removes a worktree with its registration and home", async () => {
  const trees = open();
  const tree = await trees.freshWorktree(repo, commit, "unit-1");
  mkdirSync(trees.homeOf("unit-1"), { recursive: true });
  await trees.removeWorktree(repo, "unit-1");
  expect(existsSync(tree)).toBe(false);
  expect(existsSync(trees.homeOf("unit-1"))).toBe(false);
  expect(git(mirror(), "worktree", "list")).not.toContain("unit-1");
});

describe("refusing", () => {
  it.each(["owner/unlisted", "../../etc", "OWNER/APP", `${repo}/x`])("refuses %s before any clone", async (unlisted) => {
    const cloneUrl = vi.fn(() => remote.url);
    await expect(open(cloneUrl).freshWorktree(unlisted, commit, "unit-1")).rejects.toThrow(/not listed in repos.json/);
    await expect(open(cloneUrl).removeWorktree(unlisted, "unit-1")).rejects.toThrow(/not listed in repos.json/);
    expect(cloneUrl).not.toHaveBeenCalled();
    expect(existsSync(workDir)).toBe(false);
  });

  it.each(["", ".", "..", "../x", "a/b", "/tmp/x", "-f", ".git", "a b", "a\nb", "x".repeat(101)])(
    "refuses the name %j",
    async (name) => {
      await expect(open().freshWorktree(repo, commit, name)).rejects.toThrow(/not a valid worktree name/);
      await expect(open().removeWorktree(repo, name)).rejects.toThrow(/not a valid worktree name/);
      expect(existsSync(workDir)).toBe(false);
    },
  );

  it.each(["main", "--upload-pack=x", "abc1234"])("refuses %s as a commit", async (bad) => {
    await expect(open().freshWorktree(repo, bad, "unit-1")).rejects.toThrow();
    expect(existsSync(workDir)).toBe(false);
  });
});

describe("failing", () => {
  const failure = (trees: Worktrees, at = commit) =>
    trees.freshWorktree(repo, at, "unit-1").catch((thrown: unknown) => thrown);

  it("is an InfraError when the network fails", async () => {
    const error = await failure(open(() => "http://127.0.0.1:1/owner/app.git"));
    expect(error).toBeInstanceOf(InfraError);
    expect((error as Error).message).toMatch(/git fetch failed.*127\.0\.0\.1/s);
  });

  it("is an InfraError when git takes too long", async () => {
    const trees = new Worktrees({ workDir, repos: [{ repo }], cloneUrl: () => remote.url, gitTimeoutMs: 1 });
    expect(await failure(trees)).toBeInstanceOf(InfraError);
  });

  it.each([
    ["the repository does not exist", () => open(() => join(dir, "none.git")), undefined, /git fetch failed/],
    ["the commit does not exist", () => open(), "f".repeat(40), /owner\/app has no commit ffff/],
  ])("is another error when %s", async (_kind, trees, at, message) => {
    const error = await failure(trees(), at);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InfraError);
    expect((error as Error).message).toMatch(message);
  });

  it("clones from GitHub over https unless told otherwise", async () => {
    vi.stubEnv("PATH", dir);
    writeFileSync(join(dir, "git"), '#!/bin/sh\necho "$@"\ncase "$*" in *--quiet\\ --bare) exit 0;; *) exit 1;; esac\n', { mode: 0o755 });
    const error = await failure(new Worktrees({ workDir, repos: [{ repo }] }));
    vi.unstubAllEnvs();
    expect((error as Error).message).toContain(" https://github.com/owner/app.git ");
  });
});

it("says whether a repository can be cloned, and makes nothing", async () => {
  expect(await open().cloneProblem(repo)).toBeUndefined();
  expect(await open(() => join(dir, "none.git")).cloneProblem(repo)).toMatch(/does not appear to be a git repository/);
  await expect(open().cloneProblem("owner/unlisted")).rejects.toThrow(/not listed/);
  expect(existsSync(workDir)).toBe(false);
});

describe("readRepos", () => {
  const file = () => join(dir, "repos.json");
  const reading = (content: unknown) => {
    writeFileSync(file(), typeof content === "string" ? content : JSON.stringify(content));
    return () => readRepos(file());
  };

  it("reads the list, and the committed example", () => {
    const repos = [{ repo }, { repo: "a-b/c.d_e", branch: "release/1.x", sonarProject: "a_c" }];
    expect(reading(repos)()).toEqual(repos);
    expect(readRepos(join(import.meta.dirname, "..", "..", "..", "repos.example.json"))).not.toHaveLength(0);
  });

  it("says what to do when there is no list", () => {
    expect(() => readRepos(file())).toThrow(/repos\.example\.json/);
  });

  it.each<[string, unknown]>([
    ["text that is not JSON", "{"],
    ["something else than a list", {}],
    ["a name without an owner", [{ repo: "app" }]],
    ["a URL", [{ repo: "https://github.com/owner/app" }]],
    ["a name that leaves the folder", [{ repo: "owner/.." }]],
    ["a branch that reads as an option", [{ repo, branch: "--force" }]],
    ["an unknown field", [{ repo, brnch: "main" }]],
    ["the same repository twice", [{ repo }, { repo: "Owner/App" }]],
  ])("refuses %s", (_kind, content) => {
    expect(reading(content)).toThrow(/repos\.json is not valid/);
  });
});
