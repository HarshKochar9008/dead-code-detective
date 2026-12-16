import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Candidate, type FindingType, type Ref, findingKey } from "@dcd/contracts";
import { dropAllProjects } from "../src/index.ts";

const fixturesDir = join(import.meta.dirname, "fixtures");
const created: string[] = [];

function git(dir: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args], { cwd: dir });
}

export function commitAll(dir: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-gpg-sign", "-m", "fixture");
}

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function makeRepo(fill: (dir: string) => void): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dcd-analysis-")));
  created.push(dir);
  fill(dir);
  writeFiles(dir, { ".gitignore": "node_modules\n" });
  git(dir, "init", "-q");
  commitAll(dir);
  return dir;
}

/** A committed copy of a fixture repository in a temporary folder. */
export function fixtureRepo(name: string): string {
  return makeRepo((dir) => cpSync(join(fixturesDir, name), dir, { recursive: true }));
}

/** A committed repository with just these files. */
export function repoWith(files: Record<string, string>): string {
  return makeRepo((dir) => writeFiles(dir, { "package.json": '{ "name": "t", "private": true }', ...files }));
}

/** Puts package manifests in node_modules, as an install would. */
export function install(dir: string, packages: Record<string, object>): void {
  for (const [name, manifest] of Object.entries(packages)) {
    writeFiles(dir, { [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: "1.0.0", ...manifest }) });
  }
}

export function removeRepos(): void {
  dropAllProjects();
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function candidate(type: FindingType, path: string, symbol: string): Candidate {
  return { key: findingKey(type, path, symbol), type, path, symbol, detail: "" };
}

export const unusedExport = (path: string, symbol: string) => candidate("unused-export", path, symbol);
export const unusedFile = (path: string) => candidate("unused-file", path, path);
export const unusedDependency = (name: string, path = "package.json") => candidate("unused-dependency", path, name);

export const places = (refs: Ref[]) => refs.map(({ path, line }) => `${path}:${line}`);
