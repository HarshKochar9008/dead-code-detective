import { existsSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RepoFiles, Worktrees, createFiles } from "../src/index.ts";
import { type Remote, git, makeRemote, repo, tempDir } from "./helpers.ts";

const SECRET = "target-secret-value";

let dir: string;
let remove: () => void;
let remote: Remote;
let worktrees: Worktrees;
let commit: string;

beforeEach(() => {
  ({ dir, remove } = tempDir());
  remote = makeRemote(dir);
  worktrees = new Worktrees({ workDir: join(dir, "cache"), repos: [{ repo }], cloneUrl: () => remote.url });
  commit = remote.push({
    "src/a.ts": "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n",
    "src/b.ts": 'import { one } from "./a.ts";\none.toFixed();\n',
    ".github/workflows/ci.yml": "on: push\n",
    ".env": `KEY=${SECRET}\n`,
    "config/.env.production": `KEY=${SECRET}\n`,
    "config/.env.d/one": `KEY=${SECRET}\n`,
    "logo.bin": "PNG\0\0one",
  });
});

afterEach(() => remove());

const inFiles = <T>(act: (files: RepoFiles) => T | Promise<T>, at = commit) => createFiles(worktrees)(repo, at, act);
const tree = () => join(worktrees.workDir, "worktrees", readdirSync(join(worktrees.workDir, "worktrees"))[0] ?? "");
const refusal = (act: (files: RepoFiles) => unknown) =>
  inFiles(async (files) => {
    try {
      await act(files);
      return "allowed";
    } catch (error) {
      return String(error);
    }
  });

it("gives the files of one commit, in a worktree that is gone afterwards", async () => {
  const later = remote.push({ "src/a.ts": "export const changed = 1;\n" });
  expect(await inFiles((files) => files.readFile("src/a.ts"))).toContain("one = 1");
  expect(await inFiles((files) => files.readFile("src/a.ts"), later)).toContain("changed = 1");
  await expect(inFiles(() => Promise.reject(new Error("the model failed")))).rejects.toThrow("the model failed");
  expect(readdirSync(join(worktrees.workDir, "worktrees"))).toEqual([]);
});

describe("readFile", () => {
  it("numbers the lines, and starts where it is told", async () => {
    expect(await inFiles((files) => files.readFile("src/a.ts"))).toMatch(/^1\texport const one = 1;\n2\t/);
    expect(await inFiles((files) => files.readFile("./src/a.ts", 3))).toBe("3\texport const three = 3;");
    expect(await inFiles((files) => files.readFile(".github/workflows/ci.yml"))).toContain("on: push");
  });

  it.each([
    "../../home/x",
    "src/../../x",
    "src/../src/a.ts",
    "/etc/passwd",
    ".git",
    ".git/config",
    ".GIT/config",
    ".env",
    "./.env",
    ".ENV",
    "config/.env.production",
    "config/.env.d/one",
    "src/a.ts\0.txt",
  ])("refuses %j", async (path) => {
    const said = await refusal((files) => files.readFile(path));
    expect(said).toContain("may not be read");
    expect(said).not.toContain(SECRET);
  });

  it("refuses a symbolic link that leads out, or to a file that is refused itself", async () => {
    const outside = join(dir, "outside");
    writeFileSync(outside, SECRET);
    const linked = async (target: string, path = "link") =>
      refusal((files) => {
        symlinkSync(target, join(tree(), "link"));
        return files.readFile(path);
      });
    expect(await linked(outside)).toContain("may not be read");
    expect(await linked(dir, "link/outside")).toContain("may not be read");
    expect(await linked("config/.env.production")).toContain("may not be read");
    expect(await linked("src/a.ts")).toBe("allowed");
  });

  it("explains a path that is no text file", async () => {
    expect(await refusal((files) => files.readFile("src/none.ts"))).toContain("There is no file src/none.ts");
    expect(await refusal((files) => files.readFile("src"))).toContain("not a file");
    expect(await refusal((files) => files.readFile("logo.bin"))).toContain("binary");
    expect(await refusal((files) => files.readFile("src/a.ts", 9))).toContain("only 3 lines");
  });

  it("limits the size of a file and of what it gives", async () => {
    commit = remote.push({ "long.txt": "line\n".repeat(20_000), "huge.txt": "x".repeat(1_100_000), "wide.js": "y".repeat(90_000) });
    const long = await inFiles((files) => files.readFile("long.txt"));
    expect(long.length).toBeLessThan(21_000);
    expect(long).toMatch(/continues at line \d+/);
    expect((await inFiles((files) => files.readFile("wide.js"))).length).toBeLessThan(21_000);
    expect(await refusal((files) => files.readFile("huge.txt"))).toContain("too large");
  });
});

describe("searchText", () => {
  it("finds plain text in tracked files, and never in environment files", async () => {
    expect(await inFiles((files) => files.searchText("one"))).toBe(
      [
        "src/a.ts:1:export const one = 1;",
        'src/b.ts:1:import { one } from "./a.ts";',
        "src/b.ts:2:one.toFixed();",
      ].join("\n"),
    );
    expect(await inFiles((files) => files.searchText("on.*"))).toBe("Nothing found");
    expect(await inFiles((files) => files.searchText("--no-index"))).toBe("Nothing found");
    expect(await inFiles((files) => files.searchText(SECRET))).toBe("Nothing found");
  });

  it("limits what it gives", async () => {
    commit = remote.push(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}.txt`, `needle ${"z".repeat(900)}\n`.repeat(30)])));
    const found = await inFiles((files) => files.searchText("needle"));
    expect(found.length).toBeLessThan(21_000);
    expect(found).toContain("more matches");
    expect(await refusal((files) => files.searchText("  "))).toContain("at least");
  });
});

describe("gitLog", () => {
  it("lists the commits that changed a path, the newest first", async () => {
    remote.push({ "src/b.ts": "// changed\n" });
    const newest = remote.push({ "src/a.ts": "// changed\n" });
    const log = await inFiles((files) => files.gitLog("src/a.ts"), newest);
    expect(log.split("\n")).toHaveLength(2);
    expect(log).toMatch(new RegExp(`^${newest.slice(0, 7)}\\w* \\d{4}-\\d\\d-\\d\\d change`));
    expect((await inFiles((files) => files.gitLog("."), newest)).split("\n")).toHaveLength(3);
    expect(await inFiles((files) => files.gitLog(":(top)src/none.ts"))).toBe("No commit changed it");
  });

  it("refuses what cannot be read, and runs no program that the clone's settings name", async () => {
    expect(await refusal((files) => files.gitLog("../x"))).toContain("may not be read");
    expect(await refusal((files) => files.gitLog(".env"))).toContain("may not be read");
    const ran = join(dir, "ran");
    await inFiles((files) => {
      const mirror = join(worktrees.workDir, "repos", `${repo}.git`);
      writeFileSync(join(dir, "evil"), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
      for (const name of ["gpg.program", "core.pager", "diff.external"]) git(mirror, "config", name, join(dir, "evil"));
      git(mirror, "config", "log.showSignature", "true");
      return files.gitLog(".");
    });
    expect(existsSync(ran)).toBe(false);
  });
});
