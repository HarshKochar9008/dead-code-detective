import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { packageNameOf } from "./compiler.ts";
import type { ModuleUse, Place } from "./modules.ts";
import type { Project } from "./project.ts";
import { type PackageJson, type Repository, declaredVersion, parsePackageJson } from "./repository.ts";

const SECTIONS = new Set(["dependencies", "devDependencies", "optionalDependencies"]);
/** ESLint, Babel and Jest configs name these packages by the last part. */
const SHORT_NAME = /^(?:@[\w.-]+\/)?(?:eslint-(?:plugin|config)|(?:babel-)?(?:plugin|preset)|jest-environment)-(.+)$/;

/** A dependency as one manifest declares it. */
export interface Declared {
  name: string;
  /** The package whose types this is, for `@types` packages. */
  typesOf: string | undefined;
  manifest: string;
  /** Where the manifest lists it. */
  place: Place;
}

function typesTarget(name: string): string | undefined {
  if (!name.startsWith("@types/")) return undefined;
  const target = name.slice("@types/".length);
  return target.includes("__") ? `@${target.replace("__", "/")}` : target;
}

/** The places in a manifest where packages are listed for installing, by name. */
function listings(repo: Repository, manifest: string): Map<string, number> {
  const source = ts.parseJsonText(manifest, repo.text(manifest) ?? "");
  const found = new Map<string, number>();
  const properties = (node: ts.Node | undefined) =>
    node && ts.isObjectLiteralExpression(node) ? node.properties.filter(ts.isPropertyAssignment) : [];
  for (const section of properties(source.statements[0]?.expression)) {
    if (!ts.isStringLiteral(section.name) || !SECTIONS.has(section.name.text)) continue;
    for (const { name } of properties(section.initializer)) {
      if (ts.isStringLiteral(name)) found.set(name.text, name.getStart(source));
    }
  }
  return found;
}

export function findDeclared(repo: Repository, manifest: string, name: string): Declared {
  const start = listings(repo, manifest).get(name) ?? 0;
  return { name, typesOf: typesTarget(name), manifest, place: { path: manifest, start } };
}

/** Whether a use in this file counts for the declaration: not when a nearer manifest lists the package itself. */
export function isInScope(repo: Repository, { name, manifest }: Declared, path: string): boolean {
  const nearest = repo.manifestsAbove(path).find((each) => declaredVersion(each, name) !== undefined);
  return nearest === undefined || nearest.path === manifest;
}

export function importsPackage({ name, typesOf }: Declared, { specifier }: ModuleUse): boolean {
  const imported = packageNameOf(specifier);
  if (imported === undefined) return false;
  if (typesOf === "node") return specifier.startsWith("node:") || builtinModules.includes(specifier);
  return imported === name || imported === typesOf;
}

function readManifest(path: string): PackageJson | undefined {
  try {
    return parsePackageJson(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** The manifest of an installed package as seen from a folder, looking upwards as Node does. */
function installed(repo: Repository, from: string, name: string): PackageJson | undefined {
  const workspace = repo.manifests.find(({ json }) => json.name === name);
  if (workspace) return workspace.json;
  for (const { dir } of repo.manifestsAbove(posix.join(from, "package.json"))) {
    const found = readManifest(repo.absolute(posix.join(dir, "node_modules", name, "package.json")));
    if (found) return found;
  }
  return undefined;
}

function commandsOf(name: string, { bin }: PackageJson): string[] {
  if (typeof bin === "string") return [posix.basename(name)];
  return typeof bin === "object" && bin !== null ? Object.keys(bin) : [];
}

/** Every name by which scripts and config files may use the package. */
export function namesOf(repo: Repository, { name, typesOf, manifest }: Declared): string[] {
  const shortName = SHORT_NAME.exec(name)?.[1];
  const found = installed(repo, posix.dirname(manifest), name);
  const names = [name, typesOf, shortName, ...(found ? commandsOf(name, found) : [])];
  return [...new Set(names.filter((each) => each !== undefined))];
}

/** The packages listed next to this one that expect it to be installed with them. */
function peersNeeding(repo: Repository, { name, manifest }: Declared): Place[] {
  const json = repo.manifests.find(({ path }) => path === manifest)?.json;
  const places = listings(repo, manifest);
  return Object.keys({ ...json?.dependencies, ...json?.devDependencies, ...json?.optionalDependencies })
    .filter((other) => installed(repo, posix.dirname(manifest), other)?.peerDependencies[name] !== undefined)
    .map((other) => ({ path: manifest, start: places.get(other) ?? 0 }));
}

/** Packages that compiled code imports although no source file does. */
function importedByCompiler({ repo, compiler }: Project, { name, typesOf }: Declared): boolean {
  if ((typesOf ?? name) === "react") return repo.files.some((path) => /\.[jt]sx$/.test(path));
  return name === "tslib" && compiler.resolver.usesImportHelpers;
}

/** Reasons why a package may be needed although nothing names it. */
export function undecided(project: Project, declared: Declared, isImported: boolean): Place[] {
  const { repo } = project;
  const isMissing = installed(repo, posix.dirname(declared.manifest), declared.name) === undefined;
  // Types of something that is never imported may be for globals, which nothing has to name.
  const mayBeGlobal = declared.typesOf !== undefined && !isImported;
  // Without the installed package, the commands it adds and the peers it serves are unknown.
  const self = isMissing || mayBeGlobal || importedByCompiler(project, declared) ? [declared.place] : [];
  return [...self, ...peersNeeding(repo, declared)];
}
