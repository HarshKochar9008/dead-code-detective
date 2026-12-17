import ts from "typescript";
import { type Compiler, nodeAt, resolveSymbol } from "./compiler.ts";
import type { Place } from "./modules.ts";
import { type Repository, isCode } from "./repository.ts";

/** The flagged export: its symbol, and the code in its own file that defines it. */
export interface Definition {
  path: string;
  symbol: ts.Symbol;
  nodes: ts.Node[];
}

function moduleSymbol({ checker }: Compiler, source: ts.SourceFile): ts.Symbol | undefined {
  return checker.getSymbolAtLocation(source);
}

/** The exports of a module by name. What `module.exports = x` assigns is its default. */
function exportsOf(compiler: Compiler, source: ts.SourceFile): Map<string, ts.Symbol> {
  const symbol = moduleSymbol(compiler, source);
  if (!symbol) return new Map();
  const { checker } = compiler;
  const assigned = symbol.exports?.get(ts.InternalSymbolName.ExportEquals);
  // The checker leaves out some properties of an assigned object, such as `a: b`.
  const properties = assigned ? checker.getTypeOfSymbol(assigned).getProperties().filter(isDeclared) : [];
  const named = [...properties, ...checker.getExportsOfModule(symbol)];
  return new Map([
    ...(assigned ? [["default", assigned] as const] : []),
    ...named.map((each): [string, ts.Symbol] => [each.name, each]),
  ]);
}

/** Whether a property is in the code, and not one that every string or function has. */
function isDeclared({ declarations = [] }: ts.Symbol): boolean {
  return declarations.some((node) => !node.getSourceFile().isDeclarationFile);
}

/** The local name that an export statement only passes on, as in `export { a as b }` or `exports.b = a`. */
function localSymbol({ checker }: Compiler, node: ts.Node): ts.Symbol | undefined {
  if (ts.isExportSpecifier(node)) return checker.getExportSpecifierLocalTargetSymbol(node);
  if (ts.isShorthandPropertyAssignment(node)) return checker.getShorthandAssignmentValueSymbol(node);
  let value: ts.Expression | undefined;
  if (ts.isExportAssignment(node)) value = node.expression;
  if (ts.isPropertyAssignment(node)) value = node.initializer;
  if (ts.isBinaryExpression(node)) value = node.right;
  return value && ts.isIdentifier(value) ? checker.getSymbolAtLocation(value) : undefined;
}

/** `exports.a = 1` declares the left side. The definition is the whole assignment. */
function wholeDeclaration(node: ts.Node): ts.Node {
  const { parent } = node;
  return parent && ts.isBinaryExpression(parent) && parent.left === node ? parent : node;
}

export function findDefinition(compiler: Compiler, path: string, name: string): Definition | undefined {
  const source = compiler.source(path);
  const symbol = source && exportsOf(compiler, source).get(name);
  if (!symbol) return undefined;
  const here = (each: ts.Symbol | undefined) =>
    (each?.declarations ?? []).filter((node) => node.getSourceFile() === source).map(wholeDeclaration);
  const declared = here(symbol);
  const nodes = new Set([...declared, ...declared.flatMap((node) => here(localSymbol(compiler, node)))]);
  return { path, symbol, nodes: [...nodes] };
}

/** The names a module exports. `default` is left out, because it says nothing about which module is meant. */
export function exportedNames(compiler: Compiler, path: string): string[] {
  const source = compiler.source(path);
  return source ? [...exportsOf(compiler, source).keys()].filter((name) => name !== "default") : [];
}

/** Whether the export only passes on what another file declares. */
export function isPassedOn(compiler: Compiler, { path, symbol }: Definition): boolean {
  const file = compiler.source(path);
  const declarations = resolveSymbol(compiler.checker, symbol).declarations ?? [];
  return declarations.length > 0 && declarations.every((node) => node.getSourceFile() !== file);
}

/** Whether a symbol is the definition, as opposed to something else of the same name. */
export function isDefinedBy({ nodes }: Definition, symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some((node) => nodes.includes(wholeDeclaration(node)));
}

/** Whether the export is the whole module, as with `module.exports = x`. Loading the module then uses it. */
export function isWholeModule({ symbol }: Definition): boolean {
  return symbol.escapedName === ts.InternalSymbolName.ExportEquals;
}

export function isWithin({ path, nodes }: Definition, place: Place): boolean {
  return place.path === path && nodes.some((node) => node.pos <= place.start && place.start < node.end);
}

/** Where to ask the compiler for the references of a definition. */
function namePosition(node: ts.Node): number {
  const name = ts.isBinaryExpression(node) ? assignedName(node.left) : ts.getNameOfDeclaration(node as ts.Declaration);
  return (name ?? defaultKeyword(node) ?? node).getStart();
}

function assignedName(left: ts.Expression): ts.Node {
  return ts.isPropertyAccessExpression(left) ? left.name : left;
}

function defaultKeyword(node: ts.Node): ts.Node | undefined {
  const keywords = ts.isExportAssignment(node) ? node.getChildren() : (node as ts.FunctionDeclaration).modifiers;
  return keywords?.find(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword);
}

function isReexport({ parent }: ts.Node): boolean {
  return ts.isExportSpecifier(parent) || ts.isExportAssignment(parent);
}

function isImportName({ parent }: ts.Node): boolean {
  return ts.isImportSpecifier(parent) || ts.isImportClause(parent);
}

/** The uses among one file's references. An import that only feeds a re-export is as little a use as the re-export. */
function usesIn(places: Place[], nodeOf: (place: Place) => ts.Node): Place[] {
  const others = places.filter((place) => !isReexport(nodeOf(place)));
  const onlyPassesOn = others.length < places.length && others.every((place) => isImportName(nodeOf(place)));
  return onlyPassesOn ? [] : others;
}

/** Where the compiler finds an export, the definition and re-exports included. */
export function foundReferences(repo: Repository, { service }: Compiler, { path: file, nodes }: Definition): Place[] {
  const groups = nodes.flatMap((node) => service.findReferences(repo.absolute(file), namePosition(node)) ?? []);
  return groups
    .flatMap(({ references }) => references)
    .flatMap(({ fileName, textSpan: { start } }) => {
      const path = repo.tracked(fileName);
      return path === undefined ? [] : [{ path, start }];
    });
}

/**
 * Which of the places that name an export use it. The definition itself and re-exports are not uses: who imports a
 * re-export is found as well, and a re-export that nobody imports leads nowhere.
 */
export function compilerUses(compiler: Compiler, definition: Definition, places: Place[]): Place[] {
  const byFile = new Map<string, Map<number, Place>>();
  for (const place of places) {
    if (isWithin(definition, place)) continue;
    byFile.set(place.path, (byFile.get(place.path) ?? new Map<number, Place>()).set(place.start, place));
  }
  return [...byFile].flatMap(([path, places]) => {
    const source = compiler.source(path);
    const nodeOf = ({ start }: Place) => (source ? nodeAt(source, start) : (definition.nodes[0] as ts.Node));
    return usesIn([...places.values()], nodeOf);
  });
}

/** Which of the places that name an export only pass it on from another file, as `export { a } from "./a"` does. */
export function reexportsAmong(compiler: Compiler, { path }: Definition, places: Place[]): Place[] {
  return places.filter((place) => {
    const source = place.path === path ? undefined : compiler.source(place.path);
    return source !== undefined && isReexport(nodeAt(source, place.start));
  });
}

/** Which modules export each symbol, under any name. */
export class ExportIndex {
  readonly #compiler: Compiler;
  readonly #modules = new Map<ts.Symbol, Set<string>>();

  constructor(repo: Repository, compiler: Compiler) {
    this.#compiler = compiler;
    for (const path of repo.files.filter(isCode)) {
      const source = compiler.source(path);
      for (const symbol of source ? exportsOf(compiler, source).values() : []) this.#add(symbol, path);
    }
  }

  #add(symbol: ts.Symbol, path: string): void {
    const target = resolveSymbol(this.#compiler.checker, symbol);
    this.#modules.set(target, (this.#modules.get(target) ?? new Set()).add(path));
  }

  /** Every module through which a definition can be reached, also inside an exported namespace. */
  modulesWith({ path, symbol }: Definition): Set<string> {
    const found = new Set([path]);
    for (const each of this.#modules.get(resolveSymbol(this.#compiler.checker, symbol)) ?? []) found.add(each);
    // A set also visits what is added during the loop.
    for (const each of found) {
      const source = this.#compiler.source(each);
      const module = source && moduleSymbol(this.#compiler, source);
      for (const outer of (module && this.#modules.get(module)) ?? []) found.add(outer);
    }
    return found;
  }
}

/** Whether a file exports something of its own, rather than only passing on what other files export. */
export function hasOwnExports(compiler: Compiler, path: string): boolean {
  const source = compiler.source(path);
  const symbol = source && moduleSymbol(compiler, source);
  return [...(symbol?.exports?.keys() ?? [])].some((name) => name !== ts.InternalSymbolName.ExportStar);
}
