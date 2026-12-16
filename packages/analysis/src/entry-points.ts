import { posix } from "node:path";
import { hasOwnExports } from "./exports.ts";
import { stringsIn } from "./compiler.ts";
import type { KnipView } from "./knip.ts";
import type { Place } from "./modules.ts";
import type { Project } from "./project.ts";
import { type Manifest, type Repository, isCode, isTestFile } from "./repository.ts";

export interface ManifestEntries {
  files: Set<string>;
  /** Entries that name a file which is neither tracked nor built from a tracked file that we can tell. */
  unknown: { manifest: Manifest; place: Place }[];
}

const mayBeCode = (path: string) => isCode(path) || posix.extname(path) === "";

function entryTargets({ json }: Manifest): string[] {
  const { main, module, types, typings, bin, exports, browser } = json;
  // `browser` also maps package names to each other; only its paths are files of this package.
  const browserFiles = typeof browser === "string" ? [browser] : stringsIn(browser).filter((path) => path.startsWith("."));
  return [...new Set([...stringsIn([main, module, types, typings, bin, exports]), ...browserFiles])];
}

/** The files that outsiders reach through `package.json`. */
export function manifestEntries(repo: Repository): ManifestEntries {
  const entries: ManifestEntries = { files: new Set(), unknown: [] };
  for (const manifest of repo.manifests) {
    const { main, exports } = manifest.json;
    if (main === undefined && exports === undefined) {
      for (const path of repo.sourcesOf(manifest.dir, "index.js")) entries.files.add(path);
    }
    for (const target of entryTargets(manifest)) {
      const sources = repo.sourcesOf(manifest.dir, target);
      for (const path of sources) entries.files.add(path);
      if (sources.length > 0 || !mayBeCode(target)) continue;
      const start = Math.max(repo.text(manifest.path)?.indexOf(JSON.stringify(target)) ?? 0, 0);
      entries.unknown.push({ manifest, place: { path: manifest.path, start } });
    }
  }
  return entries;
}

/**
 * Whether knip treats a file as an entry, for example because a framework loads it by convention. It marks entries whose
 * exports it looked at. Of the others it only says that they are in use, so they are entries if nothing explains that.
 */
function isKnipEntry({ compiler, modules }: Project, knip: KnipView, path: string): boolean {
  if (knip.entries.has(path)) return true;
  if (knip.analysed.has(path) || knip.unusedFiles.has(path) || !isCode(path)) return false;
  const isImported = modules.uses.some((use) => use.target === path && use.path !== path && !isTestFile(use.path));
  return !isImported || hasOwnExports(compiler, path);
}

export function isEntryPoint(project: Project, knip: KnipView, path: string): boolean {
  return project.entries.files.has(path) || isKnipEntry(project, knip, path);
}
