import { posix } from "node:path";
import ts from "typescript";
import { type Repository, dirOf, isCode, isInside } from "./repository.ts";

/** One program for the whole repository. Each file's imports are resolved with its own tsconfig, see `Resolver`. */
const PROGRAM_OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  allowImportingTsExtensions: true,
  esModuleInterop: true,
  experimentalDecorators: true,
  jsx: ts.JsxEmit.Preserve,
  module: ts.ModuleKind.ESNext,
  // Otherwise the checker does not see a CommonJS file as a module.
  moduleDetection: ts.ModuleDetectionKind.Force,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  resolveJsonModule: true,
  skipLibCheck: true,
  strict: true,
  target: ts.ScriptTarget.ESNext,
  types: [],
};

const CONFIG_FILE = /(?:^|\/)[jt]sconfig(?:\.[\w.-]+)?\.json$/;

interface Config {
  dir: string;
  options: ts.CompilerOptions;
  files: Set<string>;
}

function readConfig(repo: Repository, path: string): Config {
  const absolute = repo.absolute(path);
  const { config } = ts.readConfigFile(absolute, (name) => ts.sys.readFile(name)) as { config?: unknown };
  const parsed = ts.parseJsonConfigFileContent(config ?? {}, ts.sys, posix.dirname(absolute), undefined, absolute);
  return { dir: dirOf(path), options: parsed.options, files: new Set(parsed.fileNames) };
}

/** The package a module specifier names, or undefined for a path. */
export function packageNameOf(specifier: string): string | undefined {
  return /^(?:@[\w.~-]+\/)?[\w.~-]+/.exec(/^[./]/.test(specifier) ? "" : specifier)?.[0];
}

const isDeclaration = (path: string) => /\.d\.[cm]?ts$/.test(path);

/** Finds the tracked file that an import means. */
export class Resolver {
  readonly #repo: Repository;
  readonly #configs: Config[];
  readonly #optionsOf = new Map<string, ts.CompilerOptions[]>();
  readonly #resolved = new Map<string, string | undefined>();

  constructor(repo: Repository) {
    this.#repo = repo;
    this.#configs = repo.files
      .filter((path) => CONFIG_FILE.test(path))
      .map((path) => readConfig(repo, path))
      .sort((a, b) => b.dir.length - a.dir.length);
  }

  get usesImportHelpers(): boolean {
    return this.#configs.some(({ options }) => options.importHelpers);
  }

  /** Configs that include the file, then those in the folders above it, then plain bundler rules. */
  #optionsFor(file: string): ts.CompilerOptions[] {
    const known = this.#optionsOf.get(file);
    if (known) return known;
    const absolute = this.#repo.absolute(file);
    const owners = this.#configs.filter(({ files }) => files.has(absolute));
    const above = this.#configs.filter(({ dir }) => isInside(file, dir));
    const options = [...new Set([...owners, ...above])].map((config) => ({ ...config.options, allowJs: true }));
    const all = [...options, PROGRAM_OPTIONS];
    this.#optionsOf.set(file, all);
    return all;
  }

  resolve(specifier: string, from: string): string | undefined {
    const key = `${from}\0${specifier}`;
    if (!this.#resolved.has(key)) this.#resolved.set(key, this.#find(specifier, from));
    return this.#resolved.get(key);
  }

  #find(specifier: string, from: string): string | undefined {
    for (const options of this.#optionsFor(from)) {
      const { resolvedModule } = ts.resolveModuleName(specifier, this.#repo.absolute(from), options, ts.sys);
      const path = resolvedModule && this.#repo.tracked(resolvedModule.resolvedFileName);
      if (path) return path;
    }
    const sources = this.#inWorkspace(specifier) ?? this.#byPath(specifier, from);
    return sources.find((path) => !isDeclaration(path)) ?? sources[0];
  }

  /** Another workspace's source, also when nothing is installed or built. */
  #inWorkspace(specifier: string): string[] | undefined {
    const name = packageNameOf(specifier);
    const manifest = name === undefined ? undefined : this.#repo.manifests.find(({ json }) => json.name === name);
    if (name === undefined || !manifest) return undefined;
    const subpath = `.${specifier.slice(name.length)}`;
    const targets = [...exportTargets(manifest.json.exports, subpath)];
    if (subpath === ".") {
      const { module, main, types, typings } = manifest.json;
      targets.push(...[module, main, types, typings, "index", "src/index"].filter((target) => target !== undefined));
    } else {
      targets.push(subpath, `src/${subpath}`);
    }
    return targets.flatMap((target) => this.#repo.sourcesOf(manifest.dir, target));
  }

  /** A path that TypeScript does not resolve: another file type, or build output that stands for a source file. */
  #byPath(specifier: string, from: string): string[] {
    if (!specifier.startsWith(".")) return [];
    const path = posix.join(posix.dirname(from), specifier);
    if (path.startsWith("..")) return [];
    const dir = this.#repo.manifestsAbove(path)[0]?.dir ?? "";
    return this.#repo.sourcesOf(dir, posix.relative(dir, path));
  }
}

/** Every string in a nested value, such as the conditions under a key of `exports`. */
export function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(stringsIn) : [];
}

function exportTargets(exports: unknown, subpath: string): string[] {
  const entries = typeof exports === "object" && exports !== null ? Object.entries(exports) : [];
  if (!entries.some(([key]) => key.startsWith("."))) return subpath === "." ? stringsIn(exports) : [];
  return entries.flatMap(([key, value]) => {
    const [before = "", after] = key.split("*");
    if (after === undefined) return key === subpath ? stringsIn(value) : [];
    if (!subpath.startsWith(before) || !subpath.endsWith(after)) return [];
    const matched = subpath.slice(before.length, subpath.length - after.length);
    return stringsIn(value).map((target) => target.replaceAll("*", matched));
  });
}

export interface Compiler {
  service: ts.LanguageService;
  checker: ts.TypeChecker;
  resolver: Resolver;
  /** The parsed file, or undefined when it is not JavaScript or TypeScript. */
  source(path: string): ts.SourceFile | undefined;
}

export function createCompiler(repo: Repository): Compiler {
  const resolver = new Resolver(repo);
  const resolveModule = (specifier: string, containingFile: string): ts.ResolvedModuleWithFailedLookupLocations => {
    const from = repo.tracked(containingFile);
    const path = from && resolver.resolve(specifier, from);
    if (!path || !(isCode(path) || path.endsWith(".json"))) return { resolvedModule: undefined };
    const extension = isDeclaration(path) ? ts.Extension.Dts : posix.extname(path);
    return { resolvedModule: { resolvedFileName: repo.absolute(path), extension, isExternalLibraryImport: false } };
  };
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => PROGRAM_OPTIONS,
    getCurrentDirectory: () => repo.root,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    getScriptFileNames: () => repo.files.filter(isCode).map((path) => repo.absolute(path)),
    // A changed file gives a new project, so within this one nothing ever changes.
    getScriptVersion: () => "1",
    getScriptSnapshot: (name) => {
      const path = repo.tracked(name);
      const text = path ? repo.text(path) : ts.sys.readFile(name);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    fileExists: (name) => ts.sys.fileExists(name),
    readFile: (name) => ts.sys.readFile(name),
    resolveModuleNameLiterals: (literals, containingFile) =>
      literals.map(({ text }) => resolveModule(text, containingFile)),
  };
  const service = ts.createLanguageService(host);
  const program = service.getProgram();
  if (!program) throw new Error(`TypeScript could not load ${repo.root}`);
  return {
    service,
    checker: program.getTypeChecker(),
    resolver,
    source: (path) => program.getSourceFile(repo.absolute(path)),
  };
}

/** The smallest node at a position. Comments and punctuation have none of their own, so there it is their parent. */
export function nodeAt(source: ts.SourceFile, position: number): ts.Node {
  let node: ts.Node = source;
  for (;;) {
    const inside: ts.Node | undefined = ts.forEachChild(node, (child) =>
      child.getStart(source) <= position && position < child.end ? child : undefined,
    );
    if (!inside) return node;
    node = inside;
  }
}

/** What a name stands for, after following imports and re-exports. */
export function resolveSymbol(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return checker.getExportSymbolOfSymbol(target);
}
