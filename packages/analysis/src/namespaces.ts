import ts from "typescript";
import { type Compiler, resolveSymbol } from "./compiler.ts";
import type { ModuleIndex, ModuleUse, Place } from "./modules.ts";
import type { Repository } from "./repository.ts";

function isWrapper(node: ts.Node): boolean {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

/** Uses of a module object that say which export they take, or take none. */
function namesItsExport(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isElementAccessExpression(parent)) {
    return parent.expression === node && ts.isStringLiteralLike(parent.argumentExpression);
  }
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.expression === node;
  return ts.isQualifiedName(parent) || ts.isExpressionStatement(parent) || ts.isVoidExpression(parent);
}

function hasDefault(compiler: Compiler, path: string): boolean {
  const source = compiler.source(path);
  const symbol = source && compiler.checker.getSymbolAtLocation(source);
  return symbol?.exports?.has(ts.InternalSymbolName.Default) ?? false;
}

/**
 * Finds places where a module object is used as a whole: passed on, spread, listed or indexed by a variable. Any of the
 * module's exports may be used there without its name appearing anywhere.
 */
class NamespaceTracker {
  readonly found = new Map<string, Place[]>();
  readonly #repo: Repository;
  readonly #compiler: Compiler;

  constructor(repo: Repository, compiler: Compiler) {
    this.#repo = repo;
    this.#compiler = compiler;
  }

  track({ node, target }: ModuleUse): void {
    const parent = node?.parent;
    if (!parent) return;
    if (ts.isImportDeclaration(parent)) this.#imports(parent.importClause, target);
    if (target === undefined) return;
    if (ts.isExternalModuleReference(parent)) this.#binding(parent.parent.name, target);
    if (ts.isCallExpression(parent)) this.#loaded(parent, target);
  }

  #escapes(node: ts.Node, target: string): void {
    const path = this.#repo.tracked(node.getSourceFile().fileName);
    if (path) this.found.set(target, [...(this.found.get(target) ?? []), { path, start: node.getStart() }]);
  }

  #imports(clause: ts.ImportClause | undefined, target: string | undefined): void {
    if (clause?.name) {
      const isWhole = target !== undefined && !hasDefault(this.#compiler, target);
      this.#imported(clause.name, isWhole ? target : undefined);
    }
    const named = clause?.namedBindings;
    if (named && ts.isNamespaceImport(named)) this.#imported(named.name, target);
    if (named && ts.isNamedImports(named)) for (const { name } of named.elements) this.#imported(name, undefined);
  }

  /** An imported name stands for a whole module after `import * as`, also when another module exported that. */
  #imported(name: ts.Identifier, whole: string | undefined): void {
    const symbol = this.#compiler.checker.getSymbolAtLocation(name);
    const declaration = symbol && resolveSymbol(this.#compiler.checker, symbol).valueDeclaration;
    const isModule = declaration && ts.isSourceFile(declaration);
    const target = isModule ? this.#repo.tracked(declaration.fileName) : whole;
    if (target) this.#binding(name, target);
  }

  #loaded(call: ts.CallExpression, target: string): void {
    const then = call.parent;
    if (!ts.isPropertyAccessExpression(then) || then.name.text !== "then" || !ts.isCallExpression(then.parent)) {
      return this.#value(call, target);
    }
    const callback = then.parent.arguments[0];
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
      return this.#escapes(call, target);
    }
    if (callback.parameters[0]) this.#bindingName(callback.parameters[0].name, target);
  }

  #value(start: ts.Node, target: string): void {
    let node = start;
    while (isWrapper(node.parent)) node = node.parent;
    const { parent } = node;
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) return this.#bindingName(parent.name, target);
    if (!namesItsExport(node)) this.#escapes(node, target);
  }

  #bindingName(name: ts.BindingName, target: string): void {
    if (ts.isIdentifier(name)) return this.#binding(name, target);
    const namesAll = name.elements.every(
      (element) =>
        ts.isBindingElement(element) &&
        !element.dotDotDotToken &&
        !(element.propertyName && ts.isComputedPropertyName(element.propertyName)),
    );
    if (!namesAll) this.#escapes(name, target);
  }

  #binding(name: ts.Identifier, target: string): void {
    const { checker } = this.#compiler;
    const symbol = checker.getSymbolAtLocation(name);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && node !== name && node.text === name.text && this.#refersTo(node, symbol)) {
        this.#value(node, target);
      }
      ts.forEachChild(node, visit);
    };
    visit(name.getSourceFile());
  }

  #refersTo(node: ts.Identifier, symbol: ts.Symbol | undefined): boolean {
    const { checker } = this.#compiler;
    const { parent } = node;
    if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent) === symbol;
    if (ts.isExportSpecifier(parent)) {
      // An imported namespace that is exported again is followed through the module that exports it.
      const local = checker.getExportSpecifierLocalTargetSymbol(parent);
      return local === symbol && !(local && local.flags & ts.SymbolFlags.Alias);
    }
    return checker.getSymbolAtLocation(node) === symbol;
  }
}

/** For each module, where it is used as a whole. */
export function wholeModuleUses(repo: Repository, compiler: Compiler, { uses }: ModuleIndex): Map<string, Place[]> {
  const tracker = new NamespaceTracker(repo, compiler);
  for (const use of uses) tracker.track(use);
  return tracker.found;
}
