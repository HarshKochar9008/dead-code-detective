import { isBuiltin } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { type Compiler, packageNameOf } from "./compiler.ts";
import { type Repository, isCode, isInside } from "./repository.ts";

/** A place in a tracked file. */
export interface Place {
  path: string;
  start: number;
}

/** An import, export-from, require or import() that names its module. */
export interface ModuleUse extends Place {
  specifier: string;
  /** The tracked file it means, unless it is a package or could not be resolved. */
  target: string | undefined;
  /** Absent for a triple-slash reference. */
  node?: ts.Expression;
}

/** A load whose argument is computed, with the part of it that is fixed. */
export interface ComputedLoad extends Place {
  prefix: string;
}

export interface ModuleIndex {
  uses: ModuleUse[];
  computed: ComputedLoad[];
}

interface Fixed {
  text: string;
  complete: boolean;
}

const isJavaScript = (path: string) => /\.[cm]?jsx?$/.test(path);
const UNKNOWN: Fixed = { text: "", complete: false };
const THIS_FOLDER = /^(?:__dirname|import\.meta\.dirname)$/;
const LOADERS = /^(?:require|require\.resolve|module\.require|import\.meta\.resolve)$/;
const GLOB_LOADER = /^import\.meta\.glob(?:Eager)?$/;
const GLOB_SYNTAX = /[!()*?[\]{}]/;
const JOINS = /^(?:path\.|posix\.)?(?:join|resolve)$/;

function concat(parts: Iterable<Fixed>): Fixed {
  let text = "";
  for (const part of parts) {
    text += part.text;
    if (!part.complete) return { text, complete: false };
  }
  return { text, complete: true };
}

const fixed = (text: string): Fixed => ({ text, complete: true });

function fixedCall(node: ts.CallExpression): Fixed {
  const callee = calleeOf(node);
  const [first] = node.arguments;
  if (callee.endsWith("pathToFileURL") && first) return fixedPart(first);
  if (!JOINS.test(callee) || !first || !THIS_FOLDER.test(first.getText())) return UNKNOWN;
  return concat(node.arguments.flatMap((argument, index) => [fixed(index ? "/" : ""), fixedPart(argument)]));
}

/** The text an expression is sure to start with. */
function fixedPart(node: ts.Expression): Fixed {
  if (ts.isStringLiteralLike(node)) return fixed(node.text);
  if (THIS_FOLDER.test(node.getText())) return fixed(".");
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return fixedPart(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return concat([fixedPart(node.left), fixedPart(node.right)]);
  }
  if (ts.isTemplateExpression(node)) {
    const spans = node.templateSpans.flatMap((span) => [fixedPart(span.expression), fixed(span.literal.text)]);
    return concat([fixed(node.head.text), ...spans]);
  }
  if (ts.isPropertyAccessExpression(node) && ts.isNewExpression(node.expression)) return fixedPart(node.expression);
  if (ts.isNewExpression(node) && node.expression.getText() === "URL" && node.arguments?.[0]) {
    return fixedPart(node.arguments[0]);
  }
  return ts.isCallExpression(node) ? fixedCall(node) : UNKNOWN;
}

/** The part of a glob before its first wildcard. Exported for its test: a target's glob can be long and hostile. */
export function globStart(pattern: string): string {
  return pattern.split(GLOB_SYNTAX, 1)[0] ?? "";
}

function globPrefixes(argument: ts.Expression): string[] {
  const patterns = ts.isArrayLiteralExpression(argument) ? [...argument.elements] : [argument];
  return patterns
    .map((pattern) => (ts.isStringLiteralLike(pattern) ? pattern.text : ""))
    .filter((pattern) => !pattern.startsWith("!"))
    .map(globStart);
}

/** The text of a plain callee such as `a.b`. A long chain of calls is none, and reading it would be slow. */
function calleeOf({ expression }: ts.CallExpression): string {
  return expression.end - expression.getStart() > 40 ? "" : expression.getText();
}

function isLoad(call: ts.CallExpression): boolean {
  return call.expression.kind === ts.SyntaxKind.ImportKeyword || LOADERS.test(calleeOf(call));
}

/** The fixed starts of what a call loads: none when it loads nothing, or names its module in full. */
function computedPrefixes(call: ts.CallExpression): string[] {
  const [argument] = call.arguments;
  if (!argument) return [];
  if (GLOB_LOADER.test(calleeOf(call))) return globPrefixes(argument);
  if (calleeOf(call) === "require.context") return [`${fixedPart(argument).text}/`];
  return isLoad(call) && !ts.isStringLiteralLike(argument) ? [fixedPart(argument).text] : [];
}

/** The expression that names a module, if this node loads one. */
function specifierOf(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node)) return ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
  if (ts.isModuleDeclaration(node)) return node.name;
  return ts.isCallExpression(node) && isLoad(node) ? node.arguments[0] : undefined;
}

class Collector {
  readonly index: ModuleIndex = { uses: [], computed: [] };
  readonly #compiler: Compiler;
  readonly #source: ts.SourceFile;
  readonly #path: string;
  readonly #seen = new Set<number>();
  readonly #docs = new Set<ts.Node>();

  constructor(compiler: Compiler, source: ts.SourceFile, path: string) {
    this.#compiler = compiler;
    this.#source = source;
    this.#path = path;
  }

  collect(): ModuleIndex {
    for (const { pos, fileName } of this.#source.referencedFiles) {
      this.#use(pos, /^[./]/.test(fileName) ? fileName : `./${fileName}`);
    }
    for (const { pos, fileName } of this.#source.typeReferenceDirectives) this.#use(pos, fileName);
    this.#visit(this.#source);
    return this.index;
  }

  #use(start: number, specifier: string, node?: ts.Expression): void {
    if (this.#seen.has(start)) return;
    this.#seen.add(start);
    const target = this.#compiler.resolver.resolve(specifier, this.#path);
    this.index.uses.push({ path: this.#path, start, specifier, target, ...(node && { node }) });
  }

  #visit(node: ts.Node): void {
    const specifier = specifierOf(node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      this.#use(specifier.getStart(this.#source), specifier.text, specifier);
    }
    if (ts.isCallExpression(node)) {
      const start = node.getStart(this.#source);
      for (const prefix of computedPrefixes(node)) {
        this.index.computed.push({ path: this.#path, start, prefix });
      }
    }
    if (isJavaScript(this.#path)) this.#visitDocs(node);
    ts.forEachChild(node, (child) => this.#visit(child));
  }

  /** In JavaScript, types are imported in JSDoc, which forEachChild leaves out. */
  #visitDocs(node: ts.Node): void {
    for (const doc of ts.getJSDocCommentsAndTags(node)) {
      // Nodes inside a comment give that same comment again.
      if (this.#docs.has(doc)) continue;
      this.#docs.add(doc);
      this.#visit(doc);
    }
  }
}

export function indexModules(repo: Repository, compiler: Compiler): ModuleIndex {
  const found = repo.files.filter(isCode).flatMap((path) => {
    const source = compiler.source(path);
    return source ? [new Collector(compiler, source, path).collect()] : [];
  });
  return { uses: found.flatMap(({ uses }) => uses), computed: found.flatMap(({ computed }) => computed) };
}

/** A file and every file that loads it, directly or through others. */
export function filesLoading({ uses }: ModuleIndex, path: string): Set<string> {
  const found = new Set([path]);
  // A set also visits what is added during the loop.
  for (const file of found) {
    for (const use of uses) if (use.target === file) found.add(use.path);
  }
  return found;
}

/** Which paths a fixed prefix can lead to, or undefined when it names a package. */
function reachOf(repo: Repository, { path, prefix }: ComputedLoad): ((file: string) => boolean) | undefined {
  if (prefix.startsWith(".")) {
    const start = posix.join(posix.dirname(path), prefix).replace(/^\.\//, "");
    return (file) => file.startsWith(start);
  }
  if (prefix.startsWith("/")) return (file) => `/${file}`.includes(prefix);
  const name = packageNameOf(prefix);
  if (name === undefined) return () => true;
  const workspace = repo.manifests.find(({ json }) => json.name === name);
  if (workspace) return (file) => isInside(file, workspace.dir);
  const isPackage = isBuiltin(prefix) || repo.manifests.some(({ json }) => name in json.dependencies || name in json.devDependencies);
  return isPackage ? undefined : () => true;
}

/** Whether a computed load could load this file. A prefix that fits no tracked file proves nothing, so it could. */
export function canLoadFile(repo: Repository, load: ComputedLoad, file: string): boolean {
  const reaches = reachOf(repo, load);
  return reaches !== undefined && (reaches(file) || !repo.files.some(reaches));
}

/** Whether a computed load could load this package. */
export function canLoadPackage({ prefix }: ComputedLoad, name: string): boolean {
  return !/^[./]/.test(prefix) && (name.startsWith(prefix) || prefix.startsWith(`${name}/`));
}
