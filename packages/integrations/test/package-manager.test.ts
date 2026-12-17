import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InfraError, RefusedError } from "../src/index.ts";
import { lockfileOf, updateLockfile } from "../src/package-manager.ts";
import { tempDir, write } from "./helpers.ts";

let dir: string;
let remove: () => void;

beforeEach(() => {
  ({ dir, remove } = tempDir());
});

afterEach(() => remove());

/** Runs `updateLockfile` where each package manager is this shell script. */
function update(files: Record<string, string>, script: string, programs = ["npm", "pnpm", "yarn"]): Promise<void> {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const name of programs) writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  write(join(dir, "app"), { "package.json": "{}", ...files });
  const env = { PATH: bin, HOME: join(dir, "home") };
  return updateLockfile(Object.keys(files)[0] ?? "", { dir: join(dir, "app"), env, signal: undefined });
}

describe("updateLockfile", () => {
  it.each([
    ["package-lock.json", "{}", "npm install --package-lock-only --ignore-scripts --no-audit --no-fund"],
    ["npm-shrinkwrap.json", "{}", "npm install --package-lock-only --ignore-scripts --no-audit --no-fund"],
    ["pnpm-lock.yaml", "", "pnpm install --lockfile-only --no-frozen-lockfile --ignore-scripts"],
    ["yarn.lock", "# yarn lockfile v1\n", "yarn install --ignore-scripts"],
    ["yarn.lock", "__metadata:\n  version: 8\n", "yarn install --mode=update-lockfile --no-immutable"],
  ])("changes only %s (%j), and runs no script of a package", async (lockfile, text, command) => {
    await update({ [lockfile]: text }, 'echo "${0##*/} $*" > ran');
    expect(readFileSync(join(dir, "app", "ran"), "utf8").trim()).toBe(command);
  });

  it("is an InfraError without a network, and refused for any other failure", async () => {
    await expect(update({ "yarn.lock": "" }, "echo getaddrinfo ENOTFOUND; exit 1")).rejects.toThrow(InfraError);
    remove();
    ({ dir, remove } = tempDir());
    await expect(update({ "yarn.lock": "" }, "echo no such version; exit 1")).rejects.toThrow(
      new RefusedError("yarn could not update yarn.lock: no such version"),
    );
  });

  it("is refused without the package manager", async () => {
    await expect(update({ "pnpm-lock.yaml": "" }, "", [])).rejects.toThrow(/needs pnpm, which is not on PATH/);
  });
});

describe("lockfileOf", () => {
  it("is the nearest one in the manifest's folder or above, inside the repository", () => {
    write(dir, { "yarn.lock": "", "repo/pnpm-lock.yaml": "", "repo/a/b/package-lock.json": "", "repo/a/c/x": "" });
    const root = join(dir, "repo");
    expect(lockfileOf(root, "a/b/package.json")).toBe("a/b/package-lock.json");
    expect(lockfileOf(root, "a/c/package.json")).toBe("pnpm-lock.yaml");
    expect(lockfileOf(root, "package.json")).toBe("pnpm-lock.yaml");
    expect(lockfileOf(join(dir, "repo", "a"), "c/package.json")).toBeUndefined();
  });
});
