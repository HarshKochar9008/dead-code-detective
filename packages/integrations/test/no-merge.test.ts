import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..");
const MERGE = /(?:pulls|repos)\s*\.\s*merge|\/merges?["'`]|mergePullRequest|enablePullRequestAutoMerge/i;
const GIT_PUSH = /["'`]push["'`]/;

function sources(): string[] {
  const packages = readdirSync(join(root, "packages")).map((name) => join(root, "packages", name, "src"));
  return [...packages, join(root, "scripts")].flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.[cm]?[jt]sx?$/.test(path))
      .map((path) => join(folder, path)),
  );
}

const filesWith = (pattern: RegExp) =>
  sources()
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(root, file));

describe("the code", () => {
  it("has no call that merges a pull request", () => {
    expect(sources().length).toBeGreaterThan(50);
    expect(filesWith(MERGE)).toEqual([]);
  });

  it("pushes in one place only", () => {
    expect(filesWith(GIT_PUSH)).toEqual(["packages/integrations/src/push.ts"]);
  });

  it.each([
    "octokit.rest.pulls.merge({})",
    "octokit.pulls\n  .merge({})",
    "repos.merge({})",
    'request("PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge")',
    "`/repos/${repo}/pulls/${number}/merge`",
    'request("POST /repos/{owner}/{repo}/merges")',
    "mutation { mergePullRequest(input: {}) }",
    "mutation { enablePullRequestAutoMerge(input: {}) }",
  ])("would be caught with %s", (code) => {
    expect(MERGE.test(code)).toBe(true);
  });
});
