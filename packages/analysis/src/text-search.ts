import { posix } from "node:path";
import type { Ref } from "@dcd/contracts";
import ts from "typescript";
import { type Compiler, nodeAt } from "./compiler.ts";
import type { ModuleUse, Place } from "./modules.ts";
import type { Project } from "./project.ts";
import { type Repository, isCode, isTestFile } from "./repository.ts";

export const MAX_REFS = 50;
const MAX_LINE_LENGTH = 200;

const LOCKFILE = /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock)$/;
const PROSE_FILE = /\.(?:md|markdown|txt|rst|adoc)$|^(?:LICEN[CS]E|NOTICE|AUTHORS|CHANGELOG|README)$/i;
const HASH_COMMENTS = /\.(?:ya?ml|toml|sh|ini|conf|properties)$|^(?:Dockerfile|Makefile)$|^\.env/;
const TEST_TITLE = /^(?:describe|it|test|suite|context)\b/;

/**
 * Prose is a comment, documentation or a test's title. No program looks a name up in it, so it can describe dead code but
 * never use it. Everything else could be read by a program: strings, config, templates, other languages.
 */
export type Meaning = "prose" | "unresolved" | "explained" | "used";

export interface Question {
  /** Finds the name as a whole word. Needs the flags `g` and `u`. */
  pattern: RegExp;
  /** Places to pass over: the definition itself, and files that do not count. */
  skip(place: Place): boolean;
  /** What the name means as an identifier in code. */
  identifier(node: ts.Identifier): Meaning;
  /** What it means inside the module name of an import. */
  moduleName(use: ModuleUse): Meaning;
}

export interface Mentions {
  prose: Ref[];
  unresolved: Ref[];
  /** Where the name certainly means the candidate. */
  used: Place[];
}

export function toRef(repo: Repository, { path, start }: Place): Ref {
  const text = repo.text(path) ?? "";
  const before = text.slice(0, start).split("\n");
  const line = `${before.at(-1) ?? ""}${text.slice(start).split("\n", 1)[0] ?? ""}`.trim();
  // A tracked .env file may hold real secrets, so only the variable's name is kept.
  const shown = posix.basename(path).startsWith(".env") ? line.replace(/=.*/, "=") : line;
  return { path, line: before.length, text: shown.slice(0, MAX_LINE_LENGTH) };
}

/** One reference per line, the first 50. */
export function toRefs(repo: Repository, places: Iterable<Place>): Ref[] {
  const refs: Ref[] = [];
  let last: Place | undefined;
  for (const place of places) {
    if (last && isSameLine(repo, last, place)) continue;
    last = place;
    refs.push(toRef(repo, place));
    if (refs.length === MAX_REFS) break;
  }
  return refs;
}

function isSameLine(repo: Repository, a: Place, b: Place): boolean {
  return a.path === b.path && !repo.text(a.path)?.slice(a.start, b.start).includes("\n");
}

function isTestTitle(node: ts.Node, path: string): boolean {
  const { parent } = node;
  const isTitle = ts.isCallExpression(parent) && parent.arguments[0] === node;
  return isTitle && isTestFile(path) && TEST_TITLE.test(parent.expression.getText());
}

function isText(node: ts.Node): boolean {
  return ts.isLiteralExpression(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node) || ts.isStringLiteral(node);
}

class CodeReader {
  readonly #compiler: Compiler;
  readonly #repo: Repository;
  readonly #moduleNames: Map<string, ModuleUse>;

  constructor({ compiler, repo, modules }: Project) {
    this.#compiler = compiler;
    this.#repo = repo;
    this.#moduleNames = new Map(modules.uses.map((use) => [`${use.path}:${use.start}`, use]));
  }

  meaning(source: ts.SourceFile, place: Place, question: Question): Meaning {
    const node = nodeAt(source, place.start);
    if (ts.isIdentifier(node)) return question.identifier(node);
    if (!isText(node)) return this.#isComment(place) ? "prose" : "explained";
    const use = this.#moduleNames.get(`${place.path}:${node.getStart(source)}`);
    if (use) return question.moduleName(use);
    return isTestTitle(node, place.path) ? "prose" : "unresolved";
  }

  #isComment({ path, start }: Place): boolean {
    const file = this.#repo.absolute(path);
    return this.#compiler.service.getSpanOfEnclosingComment(file, start, false) !== undefined;
  }
}

function meaningInOtherFile(path: string, text: string, start: number): Meaning {
  const name = posix.basename(path);
  if (PROSE_FILE.test(name)) return "prose";
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return HASH_COMMENTS.test(name) && /^\s*#(?!!)/.test(text.slice(lineStart, start)) ? "prose" : "unresolved";
}

/** Looks for a name in the text of every tracked file, apart from what the compiler explains. */
export function findMentions(project: Project, question: Question): Mentions {
  const { repo, compiler } = project;
  const reader = new CodeReader(project);
  const places: Record<Meaning, Place[]> = { prose: [], unresolved: [], explained: [], used: [] };
  for (const path of repo.files) {
    const text = LOCKFILE.test(posix.basename(path)) ? undefined : repo.text(path);
    const source = isCode(path) ? compiler.source(path) : undefined;
    for (const { index: start } of text?.matchAll(question.pattern) ?? []) {
      const place = { path, start };
      if (question.skip(place)) continue;
      const meaning = source ? reader.meaning(source, place, question) : meaningInOtherFile(path, text ?? "", start);
      places[meaning].push(place);
    }
  }
  const { prose, unresolved, used } = places;
  return { prose: toRefs(repo, prose), unresolved: toRefs(repo, unresolved), used };
}
