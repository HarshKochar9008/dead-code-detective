import type { Candidate } from "@dcd/contracts";
import ts from "typescript";
import { declaredVersion, escapeRegExp, isCode, parsePackageJson } from "./repository.ts";

function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => (ts.isBindingElement(element) ? boundNames(element.name) : []));
}

const isModuleExports = (node: ts.Node) =>
  ts.isPropertyAccessExpression(node) && node.getText() === "module.exports";

/** The name in `exports.name`, `module.exports.name` or either with `["name"]`. */
function exportsMember(node: ts.Expression): string | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  if (node.expression.getText() !== "exports" && !isModuleExports(node.expression)) return undefined;
  const name = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
}

/** What `exports.a = …` and `module.exports = …` export. */
function assignedNames(node: ts.Expression): string[] {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return [];
  const { left, right } = node;
  const further = assignedNames(right);
  if (isModuleExports(left)) {
    const properties = ts.isObjectLiteralExpression(right) ? right.properties : [];
    const names = properties.flatMap(({ name }) => (name && !ts.isComputedPropertyName(name) ? [name.text] : []));
    return ["default", ...names, ...further];
  }
  const name = exportsMember(left);
  return name === undefined ? further : [name, ...further];
}

function exportedHere({ exportClause }: ts.ExportDeclaration): string[] {
  if (!exportClause) return [];
  const exported = ts.isNamedExports(exportClause) ? [...exportClause.elements] : [exportClause];
  return exported.map(({ name }) => name.text);
}

function declaredNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(({ name }) => boundNames(name));
  }
  if (ts.isExportDeclaration(statement)) return exportedHere(statement);
  if (ts.isExportAssignment(statement)) return ["default"];
  if (ts.isExpressionStatement(statement)) return assignedNames(statement.expression);
  const name = ts.getNameOfDeclaration(statement as ts.DeclarationStatement);
  const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
  const isDefault = modifiers.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword);
  return [...(name && ts.isIdentifier(name) ? [name.text] : []), ...(isDefault ? ["default"] : [])];
}

function isInManifest(text: string, { path, symbol }: Candidate): boolean {
  const json = parsePackageJson(text);
  // Nothing can be said about a broken manifest, so it does not count as cleaned up.
  return json === undefined || declaredVersion({ path, dir: "", json }, symbol) !== undefined;
}

/**
 * Whether a file still declares or exports at its top level what a candidate names. For an export also without the word
 * `export`, because code that nothing uses must go and not just be hidden.
 */
export function isStillDeclared(text: string, candidate: Candidate): boolean {
  const { type, path, symbol } = candidate;
  if (type === "unused-file") return true;
  if (type === "unused-dependency") return isInManifest(text, candidate);
  if (type === "unused-export" && isCode(path)) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    return source.statements.some((statement) => declaredNames(statement).includes(symbol));
  }
  return new RegExp(String.raw`(?<![\p{ID_Continue}$])${escapeRegExp(symbol)}(?![\p{ID_Continue}$])`, "u").test(text);
}
