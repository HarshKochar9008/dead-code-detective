import { realpathSync } from "node:fs";
import { type Compiler, createCompiler } from "./compiler.ts";
import { type ManifestEntries, manifestEntries } from "./entry-points.ts";
import { ExportIndex } from "./exports.ts";
import { type KnipOptions, type KnipView, knipView } from "./knip.ts";
import { type ModuleIndex, type Place, indexModules } from "./modules.ts";
import { wholeModuleUses } from "./namespaces.ts";
import { Repository, listTracked } from "./repository.ts";

/** Everything read from one state of a repository, shared by all candidates traced in it. */
export class Project {
  readonly repo: Repository;
  readonly compiler: Compiler;
  readonly modules: ModuleIndex;
  readonly exports: ExportIndex;
  readonly entries: ManifestEntries;
  /** For each module, the places that use it as a whole. */
  readonly wholeUses: Map<string, Place[]>;
  #knip: Promise<KnipView> | undefined;

  constructor(root: string, files: string[]) {
    this.repo = new Repository(root, files);
    this.compiler = createCompiler(this.repo);
    this.modules = indexModules(this.repo, this.compiler);
    this.exports = new ExportIndex(this.repo, this.compiler);
    this.entries = manifestEntries(this.repo);
    this.wholeUses = wholeModuleUses(this.repo, this.compiler, this.modules);
  }

  knip(options: KnipOptions): Promise<KnipView> {
    this.#knip ??= knipView(this.repo.root, options).catch((error: unknown) => {
      this.#knip = undefined;
      throw error;
    });
    return this.#knip;
  }
}

/** Each holds a whole compiler, so only the last ones used are kept, also when nobody drops them. */
const MAX_PROJECTS = 2;
const projects = new Map<string, { fingerprint: string; project: Project }>();

function remember(root: string, entry: { fingerprint: string; project: Project }): Project {
  projects.delete(root);
  projects.set(root, entry);
  for (const oldest of projects.keys()) if (projects.size > MAX_PROJECTS) projects.delete(oldest);
  return entry.project;
}

/** The project at a root. It is built again once a tracked file changed, since old evidence could call live code dead. */
export async function openProject(folder: string): Promise<Project> {
  const root = realpathSync(folder);
  const { files, fingerprint } = await listTracked(root);
  const known = projects.get(root);
  if (known?.fingerprint === fingerprint) return remember(root, known);
  return remember(root, { fingerprint, project: new Project(root, files) });
}

/** Frees the memory held for a repository. Call it once all its candidates are traced. */
export function dropProject(root: string): void {
  for (const known of projects.keys()) if (known === root || known === realRoot(root)) projects.delete(known);
}

function realRoot(root: string): string | undefined {
  try {
    return realpathSync(root);
  } catch {
    return undefined;
  }
}

export function dropAllProjects(): void {
  projects.clear();
}
