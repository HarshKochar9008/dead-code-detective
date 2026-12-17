import { mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Worktrees, readWorkDir, safeWorkDir } from "../src/index.ts";
import { repo, tempDir, write } from "./helpers.ts";

const project = join(import.meta.dirname, "..", "..", "..");

let dir: string;
let remove: () => void;

beforeEach(() => {
  ({ dir, remove } = tempDir());
});

afterEach(() => remove());

describe("readWorkDir", () => {
  it("takes WORK_DIR, else a folder in the user's cache, and makes nothing", () => {
    const home = join(dir, "home");
    const cache = join(dir, "cache");
    expect(readWorkDir({ WORK_DIR: join(dir, "a", "b"), XDG_CACHE_HOME: cache })).toBe(join(dir, "a", "b"));
    expect(readWorkDir({ WORK_DIR: " ", XDG_CACHE_HOME: cache, HOME: home })).toBe(join(cache, "dead-code-detective"));
    expect(readWorkDir({ HOME: home })).toBe(join(home, ".cache", "dead-code-detective"));
    // The standard says that a relative XDG_CACHE_HOME does not count.
    expect(readWorkDir({ XDG_CACHE_HOME: "cache", HOME: home })).toBe(join(home, ".cache", "dead-code-detective"));
    expect(readdirSync(dir)).toEqual([]);
  });

  it("finds the home of the user without HOME", () => {
    expect(readWorkDir({ XDG_CACHE_HOME: "" })).toContain(homedir());
  });
});

describe("safeWorkDir", () => {
  it.each(["data", "", "packages/integrations/new"])("refuses the folder %j of this project", (folder) => {
    expect(() => safeWorkDir(join(project, folder))).toThrow(/WORK_DIR.*is inside this project.*outside/s);
  });

  it("refuses a link into this project", () => {
    symlinkSync(project, join(dir, "link"));
    expect(() => safeWorkDir(join(dir, "link", "data"))).toThrow(/is inside this project/);
  });

  it.each(["relative/folder", "~/cache"])("refuses %s, which depends on where the crew starts", (folder) => {
    expect(() => safeWorkDir(folder)).toThrow(/WORK_DIR.*must be an absolute path/);
  });

  it.each(["node_modules", "package.json", ".git"])("refuses a folder with %s in it or above it", (name) => {
    write(dir, { [`outer/${name}`]: "" });
    for (const folder of [join(dir, "outer"), join(dir, "outer", "a", "b")]) {
      expect(() => safeWorkDir(folder)).toThrow(`WORK_DIR cannot be ${folder}: ${join(dir, "outer")} has a ${name}`);
    }
  });

  it("refuses where a link to nothing has one of those names", () => {
    symlinkSync(join(dir, "nowhere"), join(dir, "node_modules"));
    expect(() => safeWorkDir(join(dir, "a"))).toThrow(/has a node_modules/);
  });

  it("gives the real path, which is the one that Node and git look upwards from", () => {
    mkdirSync(join(dir, "real"));
    symlinkSync(join(dir, "real"), join(dir, "link"));
    expect(safeWorkDir(join(dir, "link", "new"))).toBe(join(dir, "real", "new"));
  });
});

describe("Worktrees", () => {
  it("cannot be made inside this project", () => {
    expect(() => new Worktrees({ workDir: join(project, "data"), repos: [{ repo }] })).toThrow(/is inside this project/);
  });

  it("makes no worktree beside packages that a target left above it", async () => {
    const trees = new Worktrees({ workDir: join(dir, "cache"), repos: [{ repo }] });
    write(dir, { "cache/worktrees/node_modules/left/index.js": "" });
    await expect(trees.freshWorktree(repo, "a".repeat(40), "unit-1")).rejects.toThrow(/worktrees has a node_modules/);
  });
});
