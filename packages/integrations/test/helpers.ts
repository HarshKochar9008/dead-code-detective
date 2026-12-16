import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const repo = "owner/app";

/** Runs git as a developer would, with an identity for the commits. */
export function git(cwd: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false"];
  return execFileSync("git", [...identity, ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

export function write(dir: string, files: Record<string, string>): void {
  for (const path of Object.keys(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), files[path] ?? "");
  }
}

/** A `package.json` with these scripts, and the lockfile that npm would write for it. */
export function npmPackage(scripts: Record<string, string>): Record<string, string> {
  const root = { name: "tiny", version: "1.0.0" };
  return {
    "package.json": JSON.stringify({ ...root, scripts }),
    "package-lock.json": JSON.stringify({ ...root, lockfileVersion: 3, requires: true, packages: { "": root } }),
  };
}

export interface Remote {
  /** The bare repository that stands in for GitHub. */
  url: string;
  /** Commits on top of main with just these files changed, pushes it and gives its id. */
  push(files: Record<string, string>): string;
}

export function makeRemote(dir: string): Remote {
  const url = join(dir, "remote.git");
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  git(dir, "init", "-q", "--bare", "-b", "main", url);
  git(work, "init", "-q", "-b", "main");
  return {
    url,
    push(files) {
      write(work, files);
      git(work, "add", "-A");
      git(work, "commit", "-q", "--allow-empty", "-m", "change");
      git(work, "push", "-q", url, "HEAD:main");
      return git(work, "rev-parse", "HEAD");
    },
  };
}

export function tempDir(): { dir: string; remove: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dcd-integrations-")));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Whether a process still runs. One that ended but was not collected by its parent yet does not count. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}
