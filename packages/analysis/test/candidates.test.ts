import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Candidate, compareText, findingKey } from "@dcd/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { KnipError, findCandidates } from "../src/index.ts";
import { fixtureRepo, removeRepos, repoWith } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterAll(removeRepos);

const names = (found: Candidate[]) => found.map(({ type, path, symbol }) => `${type} ${path} ${symbol}`);

describe("on the look-alikes fixture", () => {
  let found: Candidate[];

  beforeAll(async () => {
    found = await findCandidates(fixtureRepo("look-alikes"));
  });

  it("finds the dead file, export, type and dependency", () => {
    expect(names(found)).toEqual(
      expect.arrayContaining([
        "unused-file src/orphan.ts src/orphan.ts",
        "unused-export src/helpers.ts deadFn",
        "unused-export src/helpers.ts DeadType",
        "unused-dependency package.json dead-dependency",
        "unused-dependency package.json script-only-tool",
      ]),
    );
  });

  it("gives valid candidates with a 1-based line and the shared key", () => {
    for (const candidate of found) expect(Candidate.parse(candidate)).toEqual(candidate);
    expect(found.find(({ symbol }) => symbol === "deadFn")).toMatchObject({
      key: findingKey("unused-export", "src/helpers.ts", "deadFn"),
      line: 1,
    });
    expect(found.find(({ symbol }) => symbol === "dead-dependency")?.line).toBe(16);
  });

  it("sorts them and lists each once", () => {
    expect(names(found)).toEqual([...new Set(names(found))].sort(compareText));
  });
});

it("places a dependency in the manifest of the workspace that declares it", async () => {
  const found = await findCandidates(fixtureRepo("monorepo"));
  expect(names(found)).toContain("unused-dependency packages/lib/package.json shared-dependency");
});

it("gives an empty list when nothing is unused", async () => {
  expect(await findCandidates(repoWith({ "index.js": "console.log(1);\n" }))).toEqual([]);
});

describe("the child process", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("gives the target's config PATH, HOME and CI, and nothing else", async () => {
    vi.stubEnv("GITHUB_TOKEN", "secret");
    const root = repoWith({
      "index.js": "",
      "knip.js":
        'import { writeFileSync } from "node:fs";\n' +
        'console.log("noise on standard output");\n' +
        'writeFileSync("env.json", JSON.stringify(process.env));\nexport default {};\n',
    });
    await findCandidates(root, { home: "/nowhere" });
    const env = JSON.parse(readFileSync(join(root, "env.json"), "utf8")) as Record<string, string>;
    expect(env).toEqual({ PATH: process.env.PATH, HOME: "/nowhere", CI: "1" });
  });

  it("does not use the target's own knip", async () => {
    const root = repoWith({ "index.js": "", "dead.js": "exports.a = 1;\n" });
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(root, "node_modules/knip/bin"), { recursive: true });
    writeFileSync(join(root, "node_modules/knip/package.json"), '{"name":"knip","bin":"bin/knip.js"}');
    writeFileSync(join(root, "node_modules/knip/bin/knip.js"), 'require("fs").writeFileSync("ran", "")');
    expect(names(await findCandidates(root))).toEqual(["unused-file dead.js dead.js"]);
    expect(existsSync(join(root, "ran"))).toBe(false);
  });

  it("stops after the timeout and says so", async () => {
    const root = repoWith({ "knip.js": "await new Promise((done) => setTimeout(done, 60_000));\nexport default {};\n" });
    const failure = await findCandidates(root, { timeoutMs: 1500 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(KnipError);
    expect(failure).toMatchObject({ timedOut: true, message: expect.stringContaining("1.5 seconds") as string });
  });
});

describe("unusable output is an error, never an empty list", () => {
  it.each([
    ["a config that does not parse", { "knip.json": "{ nope" }, /knip\.json/],
    ["a config that ends the process early", { "knip.js": "process.exit(0);" }, /no report/],
    ["a plugin config that cannot be loaded", {
      "package.json": '{ "name": "t", "devDependencies": { "vitest": "1.0.0" } }',
      "vitest.config.ts": 'import "not-installed";\nexport default {};\n',
    }, /not-installed/],
  ])("%s", async (_, files, message) => {
    await expect(findCandidates(repoWith(files))).rejects.toThrow(message);
  });

  it("a folder without package.json", async () => {
    await expect(findCandidates(import.meta.dirname)).rejects.toThrow(/package\.json/);
  });
});
