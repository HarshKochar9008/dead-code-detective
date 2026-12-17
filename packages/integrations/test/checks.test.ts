import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type CheckResult, CheckResult as CheckSchema, type Patch, type SurveyRow } from "@dcd/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfraError, Worktrees, compare, createChecks, runChecks } from "../src/index.ts";
import { git, isRunning, makeRemote, npmPackage, repo, tempDir, write } from "./helpers.ts";

const TWO_TESTS = 'const { test } = require("node:test");\ntest("a", () => {});\ntest("b", () => {});\n';

let dir: string;
let target: string;
let workDir: string;
let remove: () => void;

beforeEach(() => {
  ({ dir, remove } = tempDir());
  workDir = join(dir, "cache");
  target = join(dir, "target");
  mkdirSync(target);
});

afterEach(() => {
  vi.unstubAllEnvs();
  remove();
});

type Name = CheckResult["name"];
const run = (limits = {}) => runChecks(target, { workDir, limits });
const statuses = (results: CheckResult[]) => Object.fromEntries(results.map(({ name, status }) => [name, status]));
const only = (results: CheckResult[], name: Name) => results.find((result) => result.name === name);

/** Puts only these shell scripts on PATH, as if nothing else was installed. */
function onlyPrograms(programs: Record<string, string>): void {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const [name, body] of Object.entries(programs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  vi.stubEnv("PATH", bin);
}

describe("runChecks", () => {
  it("runs each check, in order", async () => {
    const log = (word: string) => `node -e "fs.appendFileSync('order.txt', '${word} ')"`;
    const scripts = { typecheck: log("types"), lint: log("lint"), test: "node --test", build: log("build") };
    write(target, { ...npmPackage({ preinstall: log("install"), ...scripts }), "a.test.js": TWO_TESTS });
    const results = await run();
    for (const result of results) CheckSchema.parse(result);
    expect(results.map(({ name }) => name)).toEqual(["install", "types", "lint", "tests", "build"]);
    expect(results.map(({ status }) => status)).toEqual(Array(5).fill("pass"));
    expect(only(results, "tests")?.tests).toBe(2);
    expect(only(results, "lint")).not.toHaveProperty("tests");
    expect(readFileSync(join(target, "order.txt"), "utf8")).toBe("install types lint build ");
  });

  it("does not have the checks that the package does not have", async () => {
    write(target, npmPackage({ test: 'echo "Error: no test specified" && exit 1' }));
    expect(statuses(await run())).toEqual({
      install: "pass",
      types: "not-available",
      lint: "not-available",
      tests: "not-available",
      build: "not-available",
    });
  });

  it("has no checks at all without a package.json", async () => {
    expect(new Set((await run()).map(({ status }) => status))).toEqual(new Set(["not-available"]));
  });

  it("fails a check whose script fails, and goes on", async () => {
    const broken = `${TWO_TESTS}test("c", () => { throw new Error("broken on purpose"); });\n`;
    write(target, { ...npmPackage({ test: "node --test", build: "node -v" }), "a.test.js": broken });
    const results = await run();
    expect(statuses(results)).toMatchObject({ tests: "fail", build: "pass" });
    expect(only(results, "tests")).toMatchObject({ tests: 3 });
    expect(only(results, "tests")?.tail).toContain("broken on purpose");
  });

  it("keeps only the end of the output, without colours", async () => {
    write(target, npmPackage({ lint: String.raw`node -e "console.log('x'.repeat(9000) + '\x1b[31mred\x1b[0m')"` }));
    const tail = only(await run(), "lint")?.tail ?? "";
    expect(tail).toHaveLength(2_000);
    expect(tail.endsWith("xred")).toBe(true);
  });

  it.each(["typecheck", "type-check", "types", "tsc"])("takes the script %s for the types", async (script) => {
    write(target, npmPackage({ [script]: "node -v" }));
    expect(statuses(await run())).toMatchObject({ types: "pass" });
  });

  it("uses the target's own tsc when it has a tsconfig and no script", async () => {
    write(target, { ...npmPackage({ postinstall: "node make-tsc.js" }), "tsconfig.json": "{}" });
    const tsc = '#!/bin/sh\necho "tsc $@"\nexit 2\n';
    const make = `fs.mkdirSync("node_modules/.bin", { recursive: true });
      fs.writeFileSync("node_modules/.bin/tsc", ${JSON.stringify(tsc)}, { mode: 0o755 });`;
    write(target, { "make-tsc.js": `const fs = require("node:fs");\n${make}` });
    expect(only(await run(), "types")).toMatchObject({ status: "fail", tail: "tsc --noEmit" });
  });

  it("runs nothing more after a failed install", async () => {
    write(target, npmPackage({ preinstall: "echo no luck && exit 1", test: "touch ran" }));
    const results = await run();
    expect(only(results, "install")?.status).toBe("fail");
    expect(only(results, "install")?.tail).toContain("no luck");
    expect(new Set(results.slice(1).map(({ status }) => status))).toEqual(new Set(["not-available"]));
    expect(existsSync(join(target, "ran"))).toBe(false);
  });

  it("does not write a lockfile when there is none", async () => {
    write(target, { "package.json": npmPackage({})["package.json"] ?? "" });
    expect(statuses(await run())).toMatchObject({ install: "pass" });
    expect(readdirSync(target)).not.toContain("package-lock.json");
  });

  it("gives the target an empty home and none of our tokens, and leaves no process behind", async () => {
    vi.stubEnv("GITHUB_TOKEN", "secret");
    const escape = `
      const { spawn } = require("node:child_process");
      const { pid } = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      const { HOME, GITHUB_TOKEN = "absent" } = process.env;
      console.log(JSON.stringify({ pid, HOME, GITHUB_TOKEN, files: require("node:fs").readdirSync(HOME) }));
      process.exit(0);`;
    const home = join(workDir, "home", basename(target));
    write(home, { ".npmrc": "left=behind" });
    write(target, { ...npmPackage({ preinstall: "node look.js", lint: "node look.js" }), "look.js": escape });
    const tail = only(await run(), "lint")?.tail ?? "";
    const seen = JSON.parse(tail.slice(tail.indexOf("{"))) as { pid: number; files: string[] };
    expect(seen).toMatchObject({ HOME: home, GITHUB_TOKEN: "absent" });
    expect(seen.files).not.toContain(".npmrc");
    expect(isRunning(seen.pid)).toBe(false);
    expect(existsSync(home)).toBe(false);
  });
});

describe("what is not a result", () => {
  it("is a check that takes too long", async () => {
    write(target, npmPackage({ test: "node -e 'setInterval(() => {}, 1000)'" }));
    const thrown = expect(run({ checkMs: 1_500 })).rejects;
    await thrown.toThrow(new InfraError("The check tests took longer than its limit of 1.5 s"));
  });

  it("is an install that takes too long", async () => {
    write(target, npmPackage({ preinstall: "node -e 'setInterval(() => {}, 1000)'" }));
    await expect(run({ installMs: 1_500 })).rejects.toThrow(/install took longer than its limit of 1.5 s/);
  });

  it("is an install without a network", async () => {
    const manifest = { name: "tiny", version: "1.0.0", dependencies: { nothing: "1.0.0" } };
    const npmrc = "registry=http://127.0.0.1:1/\nfetch-retries=0\n";
    write(target, { "package.json": JSON.stringify(manifest), ".npmrc": npmrc });
    const error: unknown = await run().catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(InfraError);
    expect((error as Error).message).toMatch(/install could not reach the network.*ECONNREFUSED/s);
  });
});

describe("the package manager", () => {
  const ECHO = 'echo "${0##*/} $*"';
  const manifest = npmPackage({ lint: "x" })["package.json"] ?? "";

  it.each([
    ["package-lock.json", "{}", "npm ci", "npm run lint"],
    ["npm-shrinkwrap.json", "{}", "npm ci", "npm run lint"],
    ["pnpm-lock.yaml", "lockfileVersion: '9.0'", "pnpm install --frozen-lockfile", "pnpm run lint"],
    ["yarn.lock", "# yarn lockfile v1\n", "yarn install --frozen-lockfile", "yarn run lint"],
    ["yarn.lock", "__metadata:\n  version: 8\n", "yarn install --immutable", "yarn run lint"],
    ["README.md", "", "npm install --no-package-lock", "npm run lint"],
  ])("follows from %s (%j)", async (lockfile, text, install, lint) => {
    onlyPrograms({ npm: ECHO, pnpm: ECHO, yarn: ECHO });
    write(target, { "package.json": manifest, [lockfile]: text });
    const results = await run();
    expect(only(results, "install")).toMatchObject({ status: "pass", tail: install });
    expect(only(results, "lint")).toMatchObject({ status: "pass", tail: lint });
  });

  it("comes from corepack when it is not on PATH, also for scripts that call it", async () => {
    const shim = String.raw`printf '#!/bin/sh\necho "shim $*"\n' > "$3/$4"; /bin/chmod +x "$3/$4"`;
    onlyPrograms({ corepack: `[ "$1 $2" = "enable --install-directory" ] && ${shim}` });
    write(target, { "package.json": manifest, "pnpm-lock.yaml": "" });
    const results = await run();
    expect(only(results, "install")).toMatchObject({ status: "pass", tail: "shim install --frozen-lockfile" });
    expect(only(results, "lint")).toMatchObject({ tail: "shim run lint" });
  });

  it.each<[string, Record<string, string>]>([
    ["there is no corepack", {}],
    ["corepack fails", { corepack: "echo broken; exit 1" }],
  ])("fails the install when it is missing and %s", async (_kind, programs) => {
    onlyPrograms(programs);
    write(target, { "package.json": manifest, "pnpm-lock.yaml": "" });
    const results = await run();
    expect(only(results, "install")?.status).toBe("fail");
    expect(only(results, "install")?.tail).toMatch(/needs pnpm, which is not on PATH, and corepack/);
    expect(only(results, "lint")?.status).toBe("not-available");
  });
});

describe("compare", () => {
  const check = (name: Name, status: CheckResult["status"], tests?: number): CheckResult => ({
    name,
    status,
    ms: 1,
    tail: "",
    ...(tests !== undefined && { tests }),
  });
  const pass = [check("lint", "pass"), check("tests", "pass", 10)];

  it.each<[string, boolean, CheckResult[], CheckResult[], number]>([
    ["nothing changed", true, pass, pass, 0],
    ["a check fails now", false, pass, [check("lint", "fail"), check("tests", "pass", 10)], 0],
    ["a check is not available now", false, pass, [check("lint", "not-available"), check("tests", "pass", 10)], 0],
    ["a check is missing now", false, pass, [check("tests", "pass", 10)], 0],
    ["a check failed before too", true, [check("lint", "fail")], [check("lint", "fail")], 0],
    ["a check was not available before", true, [check("lint", "not-available")], [check("lint", "not-available")], 0],
    ["as many tests are gone as the patch removed", true, pass, [check("lint", "pass"), check("tests", "pass", 8)], 2],
    ["more tests are gone than the patch removed", false, pass, [check("lint", "pass"), check("tests", "pass", 7)], 2],
    ["the tests are no longer counted", false, pass, [check("lint", "pass"), check("tests", "pass")], 20],
    ["the tests were never counted", true, [check("tests", "pass")], [check("tests", "pass")], 0],
    ["there are more tests", true, pass, [check("lint", "pass"), check("tests", "pass", 11)], 0],
  ])("when %s: %s", (_kind, ok, baseline, after, removed) => {
    expect(compare(baseline, after, removed)).toEqual({ ok, baseline, after });
  });

  it("allows no test to go unless told so", () => {
    expect(compare(pass, [check("lint", "pass"), check("tests", "pass", 9)]).ok).toBe(false);
  });
});

describe("createChecks", () => {
  const files = { ...npmPackage({ test: "node --test" }), "a.test.js": TWO_TESTS, "b.js": "x\n" };

  /** A clone with a patch on top of its only commit, made in another worktree as the Cleaner does. */
  async function patched(change: Record<string, string>, more: Record<string, string> = {}) {
    const remote = makeRemote(dir);
    const commit = remote.push({ ...files, ...more });
    const trees = new Worktrees({ workDir, repos: [{ repo }], cloneUrl: () => remote.url });
    const tree = await trees.freshWorktree(repo, commit, "cleaner");
    write(tree, change);
    git(tree, "commit", "-qam", "patch");
    const patch: Patch = {
      unitKey: "0".repeat(12),
      branch: "dead-code/x",
      baseCommit: commit,
      commit: git(tree, "rev-parse", "HEAD"),
      files: Object.keys(change),
      diff: git(tree, "diff", "HEAD~"),
      added: 0,
      removed: 1,
      tirionSession: "s",
      vortex: "not-available",
    };
    const survey = vi.fn((): SurveyRow | undefined => undefined);
    const checks = createChecks({ worktrees: trees, save: { survey }, limits: { installMs: 5_000 } });
    return { patch, tree, survey, checks };
  }

  it("accepts a patch that breaks nothing, and leaves only the Cleaner's worktree", async () => {
    const { patch, checks, tree } = await patched({ "b.js": "" });
    const report = await checks.validate(repo, patch);
    expect(report.ok).toBe(true);
    expect(only(report.baseline, "tests")).toMatchObject({ status: "pass", tests: 2 });
    expect(only(report.after, "tests")).toMatchObject({ status: "pass", tests: 2 });
    expect(readdirSync(join(workDir, "worktrees"))).toEqual(["cleaner"]);
    expect(git(tree, "status", "--porcelain", "--ignored")).toBe("");
  });

  it("refuses a patch that breaks a test", async () => {
    const { patch, checks } = await patched({ "a.test.js": TWO_TESTS.replace("{}", "{ throw new Error(); }") });
    expect((await checks.validate(repo, patch)).ok).toBe(false);
  });

  it("accepts a patch that removes a test of the dead code", async () => {
    const { patch, checks } = await patched({ "a.test.js": TWO_TESTS.replace('test("b", () => {});\n', "") });
    const report = await checks.validate(repo, patch);
    expect(report.ok).toBe(true);
    expect(only(report.after, "tests")?.tests).toBe(1);
  });

  it("uses the baseline of the survey when there is one", async () => {
    const { patch, checks, survey } = await patched({ "b.js": "" });
    const baseline = await checks.baseline(repo, patch.baseCommit);
    expect(statuses(baseline)).toMatchObject({ install: "pass", tests: "pass" });
    const saved = baseline.map((result) => ({ ...result, tail: "saved" }));
    survey.mockReturnValue({
      repo,
      commit: patch.baseCommit,
      baseline: saved,
      reportOnly: false,
      hasTests: true,
      candidates: 0,
      finishedAt: "2026-12-17T18:30:00.000Z",
    });
    expect((await checks.validate(repo, patch)).baseline).toEqual(saved);
    expect(survey).toHaveBeenCalledWith(repo, patch.baseCommit);
  });

  it("fails a target that needs a package or a program which only this project has", async () => {
    const ours = join(import.meta.dirname, "..", "..", "..", "node_modules");
    expect(existsSync(join(ours, "zod", "package.json"))).toBe(true);
    // As `npm run crew` does.
    vi.stubEnv("PATH", `${join(ours, ".bin")}:${process.env.PATH}`);
    const scripts = { test: "node uses-zod.js", build: "tsc --version", lint: "node -v" };
    const { patch, checks } = await patched({ ...npmPackage(scripts), "b.js": "" }, { "uses-zod.js": 'require("zod");\n' });
    const after = await checks.baseline(repo, patch.commit);
    expect(statuses(after)).toMatchObject({ install: "pass", tests: "fail", build: "fail", lint: "pass" });
    expect(only(after, "tests")?.tail).toContain("Cannot find module 'zod'");
    expect(only(after, "build")?.tail).toMatch(/tsc.*not found/);
  });

  it("removes its worktree also when a check does not end", async () => {
    const { patch, checks } = await patched(npmPackage({ preinstall: "sleep 60" }));
    await expect(checks.baseline(repo, patch.commit)).rejects.toThrow(InfraError);
    expect(readdirSync(join(workDir, "worktrees"))).toEqual(["cleaner"]);
  });
});
