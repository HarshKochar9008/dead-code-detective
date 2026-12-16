import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { type Finished, runCommand } from "./process.ts";

export interface KnipOptions {
  /** The child's HOME. An empty temporary folder unless given. */
  home?: string;
  timeoutMs?: number;
}

/** Knip gave nothing that can be relied on. After a timeout the same call may succeed later. */
export class KnipError extends Error {
  override name = "KnipError";
  readonly timedOut: boolean;

  constructor(message: string, timedOut = false) {
    super(message);
    this.timedOut = timedOut;
  }
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const knipBin = join(createRequire(import.meta.url).resolve("knip"), "../../bin/knip.js");

const Item = z.object({ name: z.string(), line: z.int().positive().optional() });
const Items = z.array(Item).default([]);
const KnipReport = z.object({
  issues: z.array(
    z.object({
      file: z.string(),
      files: Items,
      exports: Items,
      types: Items,
      dependencies: Items,
      devDependencies: Items,
    }),
  ),
});
export type KnipReport = z.infer<typeof KnipReport>;
export type KnipItem = z.infer<typeof Item>;

function failure(root: string, { code, stderr, stdout }: Finished): KnipError {
  const said = stripVTControlCharacters(stderr.trim() || stdout.trim()).slice(-2000);
  return new KnipError(`knip could not analyse ${root} (exit code ${code}): ${said || "it printed nothing"}`);
}

async function runKnip(
  root: string,
  args: string[],
  { home, timeoutMs = DEFAULT_TIMEOUT_MS }: KnipOptions,
  scratch: string,
): Promise<Finished> {
  const done = await runCommand(process.execPath, [knipBin, "--no-progress", ...args], {
    cwd: root,
    home: home ?? scratch,
    timeoutMs,
  });
  if (done.timedOut) throw new KnipError(`knip did not finish ${root} within ${timeoutMs / 1000} seconds`, true);
  // 1 only means that it found something. 2 also covers a config that failed to load, which makes live code look unused.
  if (done.code !== 0 && done.code !== 1) throw failure(root, done);
  return done;
}

async function withScratch<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "dcd-knip-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function parseReport(root: string, text: string): KnipReport {
  try {
    return KnipReport.parse(JSON.parse(text));
  } catch (error) {
    throw new KnipError(`knip's report on ${root} has an unexpected form: ${String(error)}`);
  }
}

/** What knip finds unused. */
export function knipReport(root: string, options: KnipOptions = {}): Promise<KnipReport> {
  return withScratch(async (scratch) => {
    // A file, because the target's config may print to standard output.
    const file = join(scratch, "report.json");
    const done = await runKnip(root, ["--reporter", "json", "--output-file", `json=${file}`], options, scratch);
    if (!existsSync(file)) throw new KnipError(`knip gave no report on ${root}. ${failure(root, done).message}`);
    return parseReport(root, await readFile(file, "utf8"));
  });
}

export interface KnipView {
  unusedFiles: Set<string>;
  /** Files whose exports knip looked at. It skips those of framework convention files. */
  analysed: Set<string>;
  /** The analysed files that are entries. */
  entries: Set<string>;
}

const TRACED_EXPORT = /^([^\s└├│].*):[^:]+?( ⎆)?$/;

/** How knip sees the files: which are unused and which are entries. */
export async function knipView(root: string, options: KnipOptions = {}): Promise<KnipView> {
  const [report, trace] = await Promise.all([
    knipReport(root, options),
    withScratch((scratch) => runKnip(root, ["--trace"], options, scratch)),
  ]);
  const view: KnipView = {
    unusedFiles: new Set(report.issues.flatMap(({ files }) => files.map(({ name }) => name))),
    analysed: new Set(),
    entries: new Set(),
  };
  for (const line of stripVTControlCharacters(trace.stdout).split("\n")) {
    const [, path, isEntry] = TRACED_EXPORT.exec(line) ?? [];
    if (path === undefined) continue;
    view.analysed.add(path);
    if (isEntry) view.entries.add(path);
  }
  return view;
}
