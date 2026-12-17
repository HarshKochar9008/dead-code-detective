import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Candidate } from "@dcd/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InfraError, Worktrees, createAnalysis } from "../src/index.ts";
import { type Remote, makeRemote, npmPackage, repo, tempDir } from "./helpers.ts";

vi.setConfig({ testTimeout: 120_000 });

const TOKEN = "marker-token-of-the-crew";

let dir: string;
let remove: () => void;
let remote: Remote;
let commit: string;
let installs: string;

/** An install script that notes each run, with the environment that it was given. */
const noted = (then = "") => `node -e "fs.appendFileSync('${installs}', JSON.stringify(process.env) + String.fromCharCode(10))"${then}`;

function packageWith(preinstall: string): Record<string, string> {
  const files = npmPackage({ preinstall });
  const manifest = JSON.parse(files["package.json"] ?? "") as object;
  return { ...files, "package.json": JSON.stringify({ ...manifest, type: "module", main: "index.js" }) };
}

const SOURCES = {
  "index.js": 'import { live } from "./lib.js";\nlive();\n',
  "lib.js": "export function live() {}\nexport function dead() {}\n",
};

beforeEach(() => {
  ({ dir, remove } = tempDir());
  installs = join(dir, "installs");
  vi.stubEnv("GITHUB_TOKEN", TOKEN);
  remote = makeRemote(dir);
  commit = remote.push({ ...SOURCES, ...packageWith(noted()) });
});

afterEach(() => {
  vi.unstubAllEnvs();
  remove();
});

/** A second call gives what a restarted crew would have. */
function open(limits = {}) {
  const repos = [{ repo }];
  const worktrees = new Worktrees({ workDir: join(dir, "cache"), repos, cloneUrl: () => remote.url });
  return createAnalysis({ worktrees, repos, limits });
}

const installed = () => (existsSync(installs) ? readFileSync(installs, "utf8").trim().split("\n") : []);
const trees = () => readdirSync(join(dir, "cache", "worktrees"));
const symbols = (found: Candidate[]) => found.map(({ symbol }) => symbol);

async function scanned(analysis = open(), at = commit): Promise<Candidate> {
  const [dead] = await analysis.scan(repo, at);
  if (!dead) throw new Error("Nothing was found");
  return dead;
}

it("installs once for a commit, also for a restarted crew, and without our tokens", async () => {
  const first = open();
  const dead = await scanned(first);
  expect(dead).toMatchObject({ type: "unused-export", path: "lib.js", symbol: "dead" });
  expect(await first.references(repo, commit, dead)).toMatchObject({ key: dead.key, compilerRefs: [], unresolved: [] });
  const hash = await first.codeHash(repo, commit, dead);
  expect(await open().codeHash(repo, commit, dead)).toBe(hash);
  await open().references(repo, commit, dead);
  expect(installed()).toHaveLength(1);
  expect(Object.keys(JSON.parse(installed()[0] ?? "") as object)).toContain("CI");
  expect(installed().join()).not.toContain(TOKEN);
});

it("installs nothing just to identify code", async () => {
  const dead = await scanned();
  const later = remote.push({ "lib.js": "export function live() {}\nexport function dead() { return 1; }\n" });
  const before = await open().codeHash(repo, commit, dead);
  expect(await open().codeHash(repo, later, dead)).not.toBe(before);
  expect(installed()).toHaveLength(1);
  await open().references(repo, later, dead);
  expect(installed()).toHaveLength(2);
});

it("scans also when the install fails or does not end, and does not try that again", async () => {
  commit = remote.push(packageWith(noted(" && exit 1")));
  const dead = await scanned();
  await open().references(repo, commit, dead);
  expect(installed()).toHaveLength(1);

  const hanging = remote.push(packageWith(noted(" && sleep 600")));
  expect(symbols(await open({ installMs: 3_000 }).scan(repo, hanging))).toEqual(["dead"]);
});

it("keeps the last two commits of a repository, and nothing once it is told to tidy up", async () => {
  const analysis = open();
  const dead = await scanned(analysis);
  for (const text of ["two", "three"]) await analysis.codeHash(repo, remote.push({ "note.txt": text }), dead);
  expect(trees()).toHaveLength(2);
  await open().tidy();
  expect(trees()).toEqual([]);
  expect(readdirSync(join(dir, "cache", "analysis"))).toEqual([]);
  expect(symbols(await analysis.scan(repo, commit))).toEqual(["dead"]);
});

it("says that a knip that takes too long may work later", async () => {
  await expect(open({ knipMs: 1 }).scan(repo, commit)).rejects.toThrow(InfraError);
});

it("starts again after a kill in the middle of an install", async () => {
  await scanned();
  const [record = ""] = readdirSync(join(dir, "cache", "analysis"));
  const file = join(dir, "cache", "analysis", record);
  writeFileSync(file, readFileSync(file, "utf8").replace('"installed"', '"installing"'));
  await scanned();
  expect(installed()).toHaveLength(2);
});
