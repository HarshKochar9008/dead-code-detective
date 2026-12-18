import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RepoConfig } from "@dcd/integrations";
import { type Store, openStore } from "@dcd/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readConfig, realDeps } from "../src/index.ts";

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dcd-reload-"));
  store = openStore(join(dir, "data"));
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function depsWith(repos: RepoConfig[], reposFile?: string) {
  const setup = {
    config: readConfig({}),
    repos,
    workDir: join(dir, "work"),
    githubToken: "token",
    sonarToken: "",
    model: { id: "anthropic:claude-sonnet-5-5", key: "key" },
  };
  return realDeps({ setup, store, dataDir: join(dir, "data"), ...(reposFile !== undefined && { reposFile }) });
}

describe("reading repos.json again before a shift", () => {
  it("adds new repositories and updates the others in the list that every integration holds", () => {
    const repos: RepoConfig[] = [{ repo: "owner/a" }, { repo: "owner/gone" }];
    const file = join(dir, "repos.json");
    writeFileSync(file, JSON.stringify([{ repo: "owner/a", hold: "too large" }, { repo: "owner/new", branch: "dev" }]));
    const deps = depsWith(repos, file);

    const listed = deps.reloadRepos?.();

    expect(listed).toBe(repos);
    // One that left the file stays, as work may still refer to it.
    expect(repos).toEqual([{ repo: "owner/a", hold: "too large" }, { repo: "owner/gone" }, { repo: "owner/new", branch: "dev" }]);
  });

  it("keeps the list as the setup read it when there is no file to read", () => {
    const repos: RepoConfig[] = [{ repo: "owner/a" }];
    expect(depsWith(repos).reloadRepos?.()).toEqual([{ repo: "owner/a" }]);
  });

  it("says what is wrong with a file that cannot be read", () => {
    const file = join(dir, "repos.json");
    writeFileSync(file, "[{");
    expect(() => depsWith([], file).reloadRepos?.()).toThrow("repos.json is not valid");
  });
});
