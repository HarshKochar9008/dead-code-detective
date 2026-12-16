import { createHash } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { codeHash } from "../src/index.ts";
import { removeRepos, repoWith, unusedDependency, unusedExport, unusedFile, writeFiles } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000 });

afterAll(removeRepos);

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("of an export", () => {
  it("is the SHA-256 of the declaration's own text", async () => {
    const root = repoWith({ "a.ts": "// about it\nexport function foo() {}\n" });
    expect(await codeHash(root, unusedExport("a.ts", "foo"))).toBe(sha256("export function foo() {}"));
  });

  it.each([
    ["a function", "export function foo() { return 1; }", "export function foo() { return 2; }"],
    ["a constant", "export const foo = 1, b = 2;", "export const foo = 3, b = 2;"],
    ["a name exported separately", "function foo() { return 1; }\nexport { foo };", "function foo() { return 2; }\nexport { foo };"],
    ["overloads", "export function foo(a: 1): 1;\nexport function foo(a: 1) { return a; }", "export function foo(a: 2): 1;\nexport function foo(a: 1) { return a; }"],
  ])("changes with %s, and not with the rest of the file", async (_, before, after) => {
    const root = repoWith({ "a.ts": `${before}\n` });
    const foo = unusedExport("a.ts", "foo");
    const first = await codeHash(root, foo);
    writeFiles(root, { "a.ts": `import "x";\nexport const other = 1;\n\n${before}\n// end\n` });
    expect(await codeHash(root, foo)).toBe(first);
    writeFiles(root, { "a.ts": `${after}\n` });
    expect(await codeHash(root, foo)).not.toBe(first);
  });

  it("falls back to the file when the export is gone", async () => {
    const root = repoWith({ "a.ts": "export {};\n" });
    expect(await codeHash(root, unusedExport("a.ts", "foo"))).toBe(sha256("export {};\n"));
  });
});

it("of a file covers all of it, also when it is binary", async () => {
  const root = repoWith({ "a.ts": "1;\n", "b.ts": "\0" });
  expect(await codeHash(root, unusedFile("a.ts"))).toBe(sha256("1;\n"));
  expect(await codeHash(root, unusedFile("b.ts"))).toBe(sha256("\0"));
});

it("of a dependency covers its name and version range only", async () => {
  const manifest = (version: string, name = "t") => ({ "package.json": JSON.stringify({ name, devDependencies: { x: version } }) });
  const root = repoWith(manifest("^1.0.0"));
  const first = await codeHash(root, unusedDependency("x"));
  writeFiles(root, manifest("^1.0.0", "renamed"));
  expect(await codeHash(root, unusedDependency("x"))).toBe(first);
  writeFiles(root, manifest("^2.0.0"));
  expect(await codeHash(root, unusedDependency("x"))).not.toBe(first);
});

it("names the file when it is missing", async () => {
  await expect(codeHash(repoWith({}), unusedFile("gone.ts"))).rejects.toThrow(/gone\.ts/);
});
