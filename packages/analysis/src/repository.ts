import { createHash } from "node:crypto";
import { type Stats, lstatSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { compareText } from "@dcd/contracts";
import { z } from "zod";
import { runCommand } from "./process.ts";

const GIT_TIMEOUT_MS = 60_000;
const MAX_TEXT_BYTES = 1024 * 1024;
const CODE = /\.[cm]?[jt]sx?$/;
const CODE_ENDING = /(?:\.d)?\.[cm]?[jt]sx?$/;
const TEST_DIR = /(?:^|\/)(?:tests?|__tests__|__mocks__|e2e|cypress)\//;
const TEST_ENDING = /\.(?:test|spec|e2e|cy)\.[cm]?[jt]sx?$/;
const BUILD_DIR = /^(?:dist|build|lib|out|output|esm|cjs|es|umd|types)\//;

export const isCode = (path: string) => CODE.test(path);
export const isTestFile = (path: string) => TEST_DIR.test(path) || TEST_ENDING.test(path);
export const withoutEnding = (path: string) => path.replace(CODE_ENDING, "");
export const escapeRegExp = (literal: string) => literal.replace(/[$()*+./?[\\\]^{|}]/g, String.raw`\$&`);

const text = z.string().optional().catch(undefined);
const versions = z.record(z.string(), z.string()).default({}).catch({});
const PackageJson = z.object({
  name: text,
  main: text,
  module: text,
  types: text,
  typings: text,
  bin: z.unknown().optional(),
  browser: z.unknown().optional(),
  exports: z.unknown().optional(),
  dependencies: versions,
  devDependencies: versions,
  optionalDependencies: versions,
  peerDependencies: versions,
});
export type PackageJson = z.infer<typeof PackageJson>;

export interface Manifest {
  path: string;
  /** Relative to the root; empty for the root itself. */
  dir: string;
  json: PackageJson;
}

export function parsePackageJson(source: string): PackageJson | undefined {
  try {
    return PackageJson.parse(JSON.parse(source));
  } catch {
    return undefined;
  }
}

/** The version range under which a manifest lists a package that it installs for itself. */
export function declaredVersion({ json }: Manifest, name: string): string | undefined {
  return json.dependencies[name] ?? json.devDependencies[name] ?? json.optionalDependencies[name];
}

export const isInside = (path: string, dir: string) => dir === "" || path.startsWith(`${dir}/`);
export const dirOf = (path: string) => posix.dirname(path).replace(/^\.$/, "");

function statOf(path: string): Stats | undefined {
  return lstatSync(path, { throwIfNoEntry: false });
}

export interface Listing {
  files: string[];
  /** Differs as soon as any tracked file changed. */
  fingerprint: string;
}

export async function listTracked(root: string): Promise<Listing> {
  const args = ["-c", "core.fsmonitor=false", "ls-files", "-z"];
  const { code, stdout, stderr } = await runCommand("git", args, {
    cwd: root,
    home: tmpdir(),
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (code !== 0) throw new Error(`git could not list the files of ${root}: ${stderr.trim()}`);
  const files: string[] = [];
  const hash = createHash("sha256");
  for (const path of new Set(stdout.split("\0"))) {
    const stats = path === "" ? undefined : statOf(join(root, path));
    if (!stats?.isFile()) continue;
    files.push(path);
    hash.update(`${path}\0${stats.size}\0${stats.mtimeMs}\0${stats.ino}\0`);
  }
  return { files: files.toSorted(compareText), fingerprint: hash.digest("hex") };
}

/** The tracked files of a checked-out repository, and how its package manifests point at them. */
export class Repository {
  readonly root: string;
  readonly files: string[];
  readonly manifests: Manifest[];
  readonly #tracked: Set<string>;
  readonly #byStem = new Map<string, string[]>();
  readonly #texts = new Map<string, string | undefined>();

  constructor(root: string, files: string[]) {
    this.root = root;
    this.files = files;
    this.#tracked = new Set(files);
    for (const path of files.filter(isCode)) {
      const stem = withoutEnding(path);
      this.#byStem.set(stem, [...(this.#byStem.get(stem) ?? []), path]);
    }
    this.manifests = files
      .filter((path) => posix.basename(path) === "package.json")
      .flatMap((path) => {
        const json = parsePackageJson(this.text(path) ?? "");
        return json ? [{ path, dir: dirOf(path), json }] : [];
      });
  }

  has(path: string): boolean {
    return this.#tracked.has(path);
  }

  absolute(path: string): string {
    return posix.join(this.root, path);
  }

  /** The path of a tracked file relative to the root, or undefined for any other file. */
  tracked(absolute: string): string | undefined {
    if (!absolute.startsWith(`${this.root}/`)) return undefined;
    const path = absolute.slice(this.root.length + 1);
    return this.has(path) ? path : undefined;
  }

  /** A file's text, or undefined when it is not tracked, binary or too large to search. Code is never too large. */
  text(path: string): string | undefined {
    if (!this.#texts.has(path)) this.#texts.set(path, this.#read(path));
    return this.#texts.get(path);
  }

  #read(path: string): string | undefined {
    if (!this.has(path)) return undefined;
    const file = this.absolute(path);
    if (!isCode(path) && (statOf(file)?.size ?? 0) > MAX_TEXT_BYTES) return undefined;
    const bytes = readFileSync(file);
    return bytes.subarray(0, 8000).includes(0) ? undefined : bytes.toString("utf8");
  }

  /** The manifests of the folders that contain a file, the nearest first. */
  manifestsAbove(path: string): Manifest[] {
    return this.manifests.filter(({ dir }) => isInside(path, dir)).sort((a, b) => b.dir.length - a.dir.length);
  }

  #matching(path: string): string[] {
    const stem = withoutEnding(path);
    if (path.includes("*")) {
      const pattern = new RegExp(`^${stem.split("*").map(escapeRegExp).join(".+")}$`);
      return this.files.filter((file) => pattern.test(file) || pattern.test(withoutEnding(file)));
    }
    if (this.has(path)) return [path];
    return this.#byStem.get(stem) ?? this.#byStem.get(posix.join(path, "index")) ?? [];
  }

  /**
   * The tracked files behind a path in a package. The path may name build output, which is not tracked: `dist/a.js`
   * then stands for `src/a.ts` or `a.ts`.
   */
  sourcesOf(dir: string, target: string): string[] {
    const find = (path: string) => this.#matching(posix.join(dir, path));
    let path = posix.normalize(target).replace(/\/$/, "/*");
    let found = find(path);
    while (found.length === 0 && BUILD_DIR.test(path)) {
      path = path.replace(BUILD_DIR, "");
      found = find(`src/${path}`);
      if (found.length === 0) found = find(path);
    }
    return found;
  }
}
