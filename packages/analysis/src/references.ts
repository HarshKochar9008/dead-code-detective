import { posix } from "node:path";
import type { Candidate, Ref, ReferenceReport } from "@dcd/contracts";
import ts from "typescript";
import { packageNameOf, resolveSymbol } from "./compiler.ts";
import { findDeclared, importsPackage, isInScope, namesOf, undecided } from "./dependencies.ts";
import { isEntryPoint } from "./entry-points.ts";
import {
  type Definition,
  compilerUses,
  exportedNames,
  findDefinition,
  foundReferences,
  isDefinedBy,
  isPassedOn,
  isWholeModule,
  isWithin,
  reexportsAmong,
} from "./exports.ts";
import type { KnipOptions } from "./knip.ts";
import { type ModuleUse, type Place, canLoadFile, canLoadPackage, filesLoading } from "./modules.ts";
import { type Project, openProject } from "./project.ts";
import { declaredVersion, dirOf, escapeRegExp, isTestFile } from "./repository.ts";
import { MAX_REFS, type Meaning, type Mentions, findMentions, toRefs } from "./text-search.ts";

/** What was found about a candidate, before it is cut to size. */
interface Evidence {
  uses: Place[];
  mentions: Mentions;
  /** Places that may use the candidate without naming it. */
  hidden: Place[];
  dynamicReach: boolean;
  entryPoint: boolean;
  reexports?: Place[];
}

function capped(refs: Ref[]): Ref[] {
  const byPlace = new Map(refs.map((ref) => [`${ref.path}:${ref.line}`, ref]));
  return [...byPlace.values()].slice(0, MAX_REFS);
}

function toReport({ repo }: Project, key: string, evidence: Evidence): ReferenceReport {
  const { uses, mentions, hidden, dynamicReach, entryPoint, reexports = [] } = evidence;
  const inTests = uses.filter(({ path }) => isTestFile(path));
  const elsewhere = uses.filter(({ path }) => !isTestFile(path));
  return {
    key,
    // Uses outside tests come first, so that the cap never hides them.
    compilerRefs: toRefs(repo, [...elsewhere, ...inTests]),
    textMatches: capped([...mentions.unresolved, ...mentions.prose]),
    testOnly: inTests.length > 0 && elsewhere.length === 0,
    dynamicReach,
    entryPoint,
    unresolved: capped([...toRefs(repo, hidden), ...mentions.unresolved]),
    ...(reexports.length > 0 && { reexports: capped(toRefs(repo, reexports)) }),
  };
}

/** Entries in the manifest above a file that name a file we cannot find. The candidate may be part of it. */
function unknownEntries({ repo, entries }: Project, path: string): Place[] {
  const owner = repo.manifestsAbove(path)[0];
  return entries.unknown.filter(({ manifest }) => manifest === owner).map(({ place }) => place);
}

function word(names: string[], boundary: string): RegExp {
  return new RegExp(`(?<!${boundary})(?:${names.map(escapeRegExp).join("|")})(?!${boundary})`, "gu");
}

/** `a.ts`, `a.d.ts`, `a.ios.ts` and `a.js` side by side: an import of one may mean another when it is built or run. */
function variantStem(path: string): string {
  return posix.join(posix.dirname(path), posix.basename(path).split(".")[0] ?? "");
}

function isVariant(path: string, other: string): boolean {
  return path !== other && variantStem(path) === variantStem(other) && !isTestFile(other);
}

/** The declared thing that an identifier names, or undefined when the compiler does not know. */
function namedSymbol({ compiler: { checker } }: Project, node: ts.Identifier): ts.Symbol | undefined {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  // `const { a } = x` declares a variable, but it also reads the property `a` of something.
  if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent)) {
    const isProperty = (parent.propertyName ?? parent.name) === node;
    if (isProperty) return checker.getTypeAtLocation(parent.parent).getProperty(node.text);
  }
  return checker.getSymbolAtLocation(node);
}

function identifierMeaning(project: Project, definition: Definition, node: ts.Identifier): Meaning {
  const { path } = definition;
  const named = namedSymbol(project, node);
  const symbol = named && resolveSymbol(project.compiler.checker, named);
  if (symbol && isDefinedBy(definition, symbol)) return "used";
  const declarations = symbol?.declarations ?? [];
  // A declaration file describes code that is elsewhere, which may be the candidate.
  const isCertain = declarations.every((declaration) => {
    const file = project.repo.tracked(declaration.getSourceFile().fileName);
    return file === undefined || !(isVariant(path, file) || (/\.d\.[cm]?ts$/.test(file) && file !== path));
  });
  return declarations.length > 0 && isCertain ? "explained" : "unresolved";
}

/** Imports that may mean this file although the compiler ties them to another one or to none. */
function uncertainLoads(project: Project, path: string): Place[] {
  const name = word([fileWord(path)], String.raw`[\p{ID_Continue}$-]`);
  return project.modules.uses.filter(
    (use) => use.specifier.search(name) >= 0 && moduleNameMeaning(project, path, use) === "unresolved",
  );
}

function mentionsOfExport(
  project: Project,
  name: string,
  definition: Definition | undefined,
  skip: (place: Place) => boolean,
): Mentions {
  return findMentions(project, {
    pattern: word([name], String.raw`[\p{ID_Continue}$]`),
    skip,
    identifier: (node) => (definition ? identifierMeaning(project, definition, node) : "unresolved"),
    moduleName: () => "explained",
  });
}

/** The files in which a use of the export can be: for a re-export only those that load it, since others use the original. */
function reachable({ compiler, modules }: Project, definition: Definition): (file: string) => boolean {
  if (!isPassedOn(compiler, definition)) return () => true;
  const files = filesLoading(modules, definition.path);
  return (file) => files.has(file);
}

async function traceExport(project: Project, candidate: Candidate, options: KnipOptions): Promise<Evidence> {
  const { repo, compiler, modules, wholeUses } = project;
  const { path, symbol } = candidate;
  const definition = findDefinition(compiler, path, symbol);
  const counts = definition ? reachable(project, definition) : () => true;
  const through = definition ? [...project.exports.modulesWith(definition)].filter(counts) : [path];
  const loads = modules.computed.filter((load) => through.some((file) => canLoadFile(repo, load, file)));
  const whole = through.flatMap((file) => wholeUses.get(file) ?? []);
  const knip = await project.knip(options);
  const skip = (place: Place) => definition !== undefined && isWithin(definition, place);
  const mentions = mentionsOfExport(project, symbol, definition, skip);
  const loaders = definition && isWholeModule(definition) ? modules.uses.filter((use) => use.target === path) : [];
  // `findReferences` misses some uses that are found by name, such as all those of `module.exports = { name }`.
  const found = definition ? [...foundReferences(repo, compiler, definition), ...mentions.used, ...loaders] : [];
  const uses = definition ? compilerUses(compiler, definition, found) : [];
  return {
    uses: uses.filter((use) => counts(use.path)),
    reexports: definition ? reexportsAmong(compiler, definition, found).filter((each) => counts(each.path)) : [],
    mentions,
    hidden: [
      ...(definition ? [] : [startOf(path)]),
      ...loads,
      ...whole,
      ...uncertainLoads(project, path),
      ...unknownEntries(project, path),
    ],
    dynamicReach: loads.length > 0 || whole.length > 0,
    entryPoint: through.some((file) => isEntryPoint(project, knip, file)),
  };
}

const startOf = (path: string): Place => ({ path, start: 0 });

/** The word that text uses for a file: its name without endings, or for an index file the folder's name. */
function fileWord(path: string): string {
  const name = posix.basename(variantStem(path));
  return name === "index" && dirOf(path) !== "" ? posix.basename(dirOf(path)) : name;
}

function moduleNameMeaning({ repo }: Project, path: string, { specifier, target }: ModuleUse): Meaning {
  if (target !== undefined) return isVariant(path, target) ? "unresolved" : "explained";
  const name = packageNameOf(specifier);
  const isPackage = name !== undefined && repo.manifests.some((manifest) => declaredVersion(manifest, name) !== undefined);
  return isPackage ? "explained" : "unresolved";
}

/** A file is alive if anything names the file, or names something that it exports. */
function mentionsOfFile(project: Project, path: string): Mentions {
  const skip = (place: Place) => place.path === path;
  const ofFile = findMentions(project, {
    pattern: word([fileWord(path)], String.raw`[\p{ID_Continue}$-]`),
    skip,
    // An identifier names a variable or a property. Only text can name a file.
    identifier: () => "explained",
    moduleName: (use) => moduleNameMeaning(project, path, use),
  });
  const ofExports = exportedNames(project.compiler, path).map((name) =>
    mentionsOfExport(project, name, findDefinition(project.compiler, path, name), skip),
  );
  const all = [ofFile, ...ofExports];
  return {
    prose: all.flatMap(({ prose }) => prose),
    unresolved: all.flatMap(({ unresolved }) => unresolved),
    used: all.flatMap(({ used }) => used),
  };
}

async function traceFile(project: Project, { path }: Candidate, options: KnipOptions): Promise<Evidence> {
  const { repo, modules } = project;
  const loads = modules.computed.filter((load) => canLoadFile(repo, load, path));
  const knip = await project.knip(options);
  const importers = modules.uses.filter((use) => use.target === path && use.path !== path);
  const mentions = mentionsOfFile(project, path);
  return {
    uses: importers.length > 0 ? importers : mentions.used,
    mentions,
    hidden: [...(repo.has(path) ? [] : [startOf(path)]), ...loads, ...unknownEntries(project, path)],
    dynamicReach: loads.length > 0,
    entryPoint: isEntryPoint(project, knip, path),
  };
}

function traceDependency(project: Project, { path, symbol }: Candidate): Evidence {
  const { repo, modules } = project;
  const declared = findDeclared(repo, path, symbol);
  const uses = modules.uses.filter((use) => importsPackage(declared, use) && isInScope(repo, declared, use.path));
  const loads = modules.computed.filter((load) => canLoadPackage(load, symbol) && isInScope(repo, declared, load.path));
  const name = word(namesOf(repo, declared), String.raw`[\p{ID_Continue}@$-]`).source;
  return {
    uses,
    mentions: findMentions(project, {
      // `@scope/name` does not mention `name`, but `node_modules/name` does.
      pattern: new RegExp(String.raw`(?<!@[\w.-]+/)${name}`, "gu"),
      skip: (place) =>
        (place.path === declared.place.path && place.start === declared.place.start + 1) ||
        !isInScope(repo, declared, place.path),
      identifier: () => "explained",
      moduleName: () => "explained",
    }),
    hidden: [...loads, ...undecided(project, declared, uses.length > 0)],
    dynamicReach: loads.length > 0,
    entryPoint: false,
  };
}

function trace(project: Project, candidate: Candidate, options: KnipOptions): Evidence | Promise<Evidence> {
  switch (candidate.type) {
    case "unused-export":
      return traceExport(project, candidate, options);
    case "unused-file":
      return traceFile(project, candidate, options);
    case "unused-dependency":
      return traceDependency(project, candidate);
    default:
      throw new Error(`Tracing references of type ${candidate.type} is not supported yet`);
  }
}

/**
 * Looks for anything that may use a candidate. Whatever cannot be decided is in `unresolved` or `dynamicReach`, so that
 * it lowers the confidence. What the compiler ties to something else, such as another function's variable of the same
 * name, is not listed.
 */
export async function traceReferences(
  root: string,
  candidate: Candidate,
  options: KnipOptions = {},
): Promise<ReferenceReport> {
  const project = await openProject(root);
  return toReport(project, candidate.key, await trace(project, candidate, options));
}
