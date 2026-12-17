import { describe, expect, it } from "vitest";
import { isStillDeclared } from "../src/index.ts";
import { candidate } from "./helpers.ts";

const inCode = (text: string, symbol = "foo", path = "a.ts") =>
  isStillDeclared(text, candidate("unused-export", path, symbol));

describe("isStillDeclared", () => {
  it.each([
    "export const foo = 1;",
    "const foo = 1;",
    "let a, foo;",
    "const { a: { foo }, ...rest } = x;",
    "const [, foo] = x;",
    "export async function foo() {}",
    "class foo {}",
    "export abstract class foo {}",
    "export interface foo {}",
    "type foo = 1;",
    "export enum foo { a }",
    "declare function foo(): void;",
    "namespace foo {}",
    "const a = 1; export { a as foo };",
    'export { foo } from "./b";',
    'export * as foo from "./b";',
    "exports.foo = 1;",
    "module.exports.foo = () => {};",
    'exports["foo"] = 1;',
    "exports.a = exports.foo = 1;",
    "module.exports = { a, foo };",
    "module.exports = { foo: a };",
    "module.exports = { foo() {} };",
  ])("finds foo in %s", (text) => {
    expect(inCode(text)).toBe(true);
  });

  it.each([
    "",
    "export const bar = 1; // foo",
    'const bar = "foo";',
    "function bar() { const foo = 1; return foo; }",
    "const { foo: bar } = x;",
    "const bar = { foo: 1 };",
    "const foo_ = 1, afoo = 2;",
    'import { foo } from "./b";',
    "const bar = 1; export { bar as baz };",
    "module.exports = { foo: undefined }.a;",
    "other.foo = 1;",
    'export * from "./foo";',
    "foo();",
  ])("finds no foo in %j", (text) => {
    expect(inCode(text)).toBe(false);
  });

  it.each([
    ["export default 1;", true],
    ["export default function bar() {}", true],
    ["export default class {}", true],
    ["const a = 1; export { a as default };", true],
    ["module.exports = bar;", true],
    ["export function bar() {}", false],
    ["exports.bar = 1;", false],
  ])("looks for the default export in %s", (text, found) => {
    expect(inCode(text, "default")).toBe(found);
  });

  it("reads JSX, and in a file that is not code looks for the word", () => {
    expect(inCode("export const foo = () => <b>x</b>;", "foo", "a.jsx")).toBe(true);
    expect(inCode("<script>export let foo;</script>", "foo", "a.vue")).toBe(true);
    expect(inCode("<script>export let foot;</script>", "foo", "a.vue")).toBe(false);
  });

  it("means the whole file for an unused file", () => {
    expect(isStillDeclared("", candidate("unused-file", "a.ts", "a.ts"))).toBe(true);
  });

  it.each([
    ['{ "dependencies": { "left": "1" } }', true],
    ['{ "devDependencies": { "left": "1" } }', true],
    ['{ "optionalDependencies": { "left": "1" } }', true],
    ['{ "dependencies": { "left-pad": "1" }, "description": "left" }', false],
    ["{}", false],
    ["{ broken", true],
  ])("looks for a dependency in %s", (text, found) => {
    expect(isStillDeclared(text, candidate("unused-dependency", "package.json", "left"))).toBe(found);
  });
});
