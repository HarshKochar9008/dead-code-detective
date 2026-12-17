import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeGitHub, fakeGitHub } from "../../integrations/test/fake-github.ts";
import { type Remote, makeRemote, repo } from "../../integrations/test/helpers.ts";
import { checkSetup, readSetup } from "../src/index.ts";

const KEY = "marker-model-key-123456";
const TOKEN = "marker-github-token-123456";

let dir: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "dcd-setup-")));
  env = { GITHUB_TOKEN: TOKEN, MODEL: "openai:some-model", OPENAI_API_KEY: KEY, WORK_DIR: join(dir, "cache") };
  list([{ repo }]);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const list = (repos: unknown) => writeFileSync(join(dir, "repos.json"), JSON.stringify(repos));
const problems = () => readSetup(dir, env).problems;

describe("the setup", () => {
  it("is complete with repos.json, a token and a model", () => {
    const { setup, problems: none } = readSetup(dir, env);
    expect(none).toEqual([]);
    expect(setup).toMatchObject({
      repos: [{ repo }],
      workDir: join(dir, "cache"),
      githubToken: TOKEN,
      sonarToken: "",
      model: { id: "openai:some-model", key: KEY },
      config: { tirionBin: "tirion" },
    });
    expect(readdirSync(dir)).toEqual(["repos.json"]);
  });

  it("names everything that is missing or wrong at once, and no value", () => {
    rmSync(join(dir, "repos.json"));
    env = { MODEL: `acme:${KEY}`, SHIFT_HOURS: "long", WORK_DIR: "relative" };
    const text = problems().join("\n");
    for (const name of ["repos.json", "GITHUB_TOKEN", "MODEL", "SHIFT_HOURS", "WORK_DIR"]) expect(text).toContain(name);
    expect(problems()).toHaveLength(5);
    expect(text).not.toContain(KEY);
    expect(readSetup(dir, env).setup).toBeUndefined();
  });

  it("needs at least one repository", () => {
    list([]);
    expect(problems()).toEqual([expect.stringContaining("repos.json lists no repository")]);
  });
});

describe("the check", () => {
  let github: FakeGitHub;
  let remote: Remote;

  beforeEach(async () => {
    github = await fakeGitHub();
    remote = makeRemote(dir);
    github.branches = [{ name: "main", commit: { sha: remote.push({ "a.txt": "one\n" }) } }];
  });

  afterEach(() => github.close());

  async function check(cloneUrl = remote.url) {
    const results = await checkSetup(readSetup(dir, env), { apiUrl: github.url, cloneUrl: () => cloneUrl });
    const text = results.map((each) => each.text).join("\n");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(TOKEN);
    return { text, failed: results.filter(({ ok }) => !ok).map((each) => each.text) };
  }

  it("says what works, and writes nothing here or on GitHub", async () => {
    env.TIRION_BIN = process.execPath;
    const before = readdirSync(dir);
    const { text, failed } = await check();
    expect(failed).toEqual([]);
    expect(text).toMatch(/git version \d/);
    expect(text).toContain(`Tirion: ${process.version}`);
    expect(text).toContain(`${repo}: its main branch is at `);
    expect(text).toContain("SONAR_TOKEN is not set");
    expect(github.writes()).toEqual([]);
    expect(readdirSync(dir)).toEqual(before);
  });

  it("says what does not work, and goes on with the rest", async () => {
    env.TIRION_BIN = "no-such-tirion";
    list([{ repo: "owner/gone" }, { repo }]);
    const { text, failed } = await check();
    expect(failed).toEqual([
      expect.stringMatching(/Tirion: .*no-such-tirion.*not installed/),
      expect.stringMatching(/owner\/gone: .*404/),
    ]);
    expect(text).toContain(`${repo}: its main branch is at `);
  });

  it.each([
    ["cannot be cloned without a token", { permissions: { push: true } }, "none.git", /cannot be cloned/],
    ["may not be pushed to", { permissions: { push: false } }, "remote.git", /may not push/],
  ])("says when a repository %s", async (_kind, extra, url, message) => {
    env.TIRION_BIN = process.execPath;
    github.override = ({ path }) =>
      path === `/repos/${repo}` ? { body: { full_name: repo, default_branch: "main", ...extra } } : undefined;
    expect((await check(join(dir, url))).failed).toEqual([expect.stringMatching(message)]);
  });

  it("still looks at the programs when the configuration is not complete", async () => {
    env = { TIRION_BIN: process.execPath };
    const { text, failed } = await check();
    expect(failed).toEqual([expect.stringContaining("GITHUB_TOKEN"), expect.stringContaining("MODEL")]);
    expect(text).toContain(process.version);
    expect(github.requests).toEqual([]);
  });
});
