import { afterAll, describe, expect, it, vi } from "vitest";
import { dropProject, traceReferences } from "../src/index.ts";
import { globStart } from "../src/modules.ts";
import { openProject } from "../src/project.ts";
import { commitAll, install, places, removeRepos, repoWith, unusedDependency, unusedExport, unusedFile, writeFiles } from "./helpers.ts";

/** Ways in which live code can look dead. Each must leave a trace that stops it from being rated high. */

vi.setConfig({ testTimeout: 60_000 });

afterAll(removeRepos);

const LIB = { "lib.ts": "export const foo = 1;\nexport const other = 2;\n" };
const traceFoo = (files: Record<string, string>) => traceReferences(repoWith({ ...LIB, ...files }), unusedExport("lib.ts", "foo"));

describe("a use that the compiler can follow", () => {
  it.each([
    ["a namespace import", 'import * as lib from "./lib";\nconsole.log(lib.foo);\n', ["a.ts:2"]],
    ["a renamed import", 'import { foo as bar } from "./lib.js";\nconsole.log(bar);\n', ["a.ts:1", "a.ts:2"]],
    ["import() with await", 'const { foo } = await import("./lib");\nconsole.log(foo);\n', ["a.ts:1"]],
    ["import() with then", 'void import("./lib").then((lib) => lib.foo);\n', ["a.ts:1"]],
    ["an import type", 'export type Foo = typeof import("./lib").foo;\n', ["a.ts:1"]],
    ["an import that nothing uses", 'import { foo } from "./lib";\n', ["a.ts:1"]],
  ])("%s", async (_, text, expected) => {
    const report = await traceFoo({ "a.ts": text });
    expect(places(report.compilerRefs)).toEqual(expect.arrayContaining(expected));
    expect(report).toMatchObject({ dynamicReach: false, unresolved: [], testOnly: false });
  });

  it.each([
    ["export *", 'export * from "./lib";\n', 'import { foo } from "./barrel";\nfoo;\n'],
    ["a renamed re-export", 'export { foo as bar } from "./lib";\n', 'import { bar } from "./barrel";\nbar;\n'],
    ["export * as", 'export * as lib from "./lib";\n', 'import { lib } from "./barrel";\nlib.foo;\n'],
    ["import, then export", 'import { foo } from "./lib";\nexport { foo };\n', 'import { foo } from "./barrel";\nfoo;\n'],
  ])("through %s", async (_, barrel, user) => {
    expect(places((await traceFoo({ "barrel.ts": barrel, "a.ts": user })).compilerRefs)).toContain("a.ts:2");
    expect((await traceFoo({ "barrel.ts": barrel })).compilerRefs).toEqual([]);
  });

  it("of a re-export only where the re-export is loaded", async () => {
    const files = {
      "barrel.ts": 'export { foo } from "./lib";\n',
      "direct.ts": 'import { foo } from "./lib";\nfoo;\n',
    };
    const foo = unusedExport("barrel.ts", "foo");
    const unused = await traceReferences(repoWith({ ...LIB, ...files }), foo);
    expect(unused).toMatchObject({ compilerRefs: [], unresolved: [], entryPoint: false });
    const user = { "a.ts": 'import { foo } from "./barrel";\nfoo;\n' };
    const used = await traceReferences(repoWith({ ...LIB, ...files, ...user }), foo);
    expect(places(used.compilerRefs)).toEqual(["a.ts:1", "a.ts:2"]);
  });

  it("inside its own file", async () => {
    const root = repoWith({ "lib.ts": "function foo() {}\nexport { foo };\nfoo();\n" });
    expect(places((await traceReferences(root, unusedExport("lib.ts", "foo"))).compilerRefs)).toEqual(["lib.ts:3"]);
  });

  it.each([
    ["a named object", "function foo() {}\nmodule.exports = { foo };\n"],
    ["an object with a value", "function local() {}\nmodule.exports = { foo: local };\n"],
    ["an assignment", "function local() {}\nexports.foo = local;\n"],
  ])("of a CommonJS export written as %s", async (_, text) => {
    for (const user of ['const { foo: x } = require("./c");\n', 'require("./c").foo();\n', 'const c = require("./c"); c.foo();\n']) {
      const root = repoWith({ "c.js": text, "a.js": user });
      expect(places((await traceReferences(root, unusedExport("c.js", "foo"))).compilerRefs)).toEqual(["a.js:1"]);
    }
  });

  it.each([
    ["a function", "d.ts", "export default function () {}\n", 'import d from "./d";\nd();\n'],
    ["a value", "d.ts", "export default { a: 1 };\n", 'import d from "./d";\nd;\n'],
    ["a name", "d.ts", "const x = 1;\nexport default x;\n", 'import d from "./d";\nd;\n'],
    ["import()", "d.ts", "export default 1;\n", '\n(await import("./d")).default;\n'],
    ["module.exports", "d.js", "module.exports = class {};\n", '\nnew (require("./d"))();\n'],
  ])("of a default export: %s", async (_, path, text, user) => {
    const root = repoWith({ [path]: text, [path.replace("d.", "a.")]: user });
    const report = await traceReferences(root, unusedExport(path, "default"));
    expect(places(report.compilerRefs)).toContain(`${path.replace("d.", "a.")}:2`);
  });
});

describe("a module used as a whole, where no name appears", () => {
  it.each([
    ["listed", 'import * as lib from "./lib";\nObject.values(lib);\n', "a.ts:2"],
    ["indexed", 'import * as lib from "./lib";\nexport const get = (key: "other") => lib[key];\n', "a.ts:2"],
    ["spread", 'import * as lib from "./lib";\nconsole.log({ ...lib });\n', "a.ts:2"],
    ["shorthand", 'import * as lib from "./lib";\nconsole.log({ lib });\n', "a.ts:2"],
    ["lazy", 'declare function lazy(load: () => unknown): void;\nlazy(() => import("./lib"));\n', "a.ts:2"],
    ["rest", 'const { other, ...rest } = await import("./lib");\nconsole.log(other, rest);\n', "a.ts:1"],
    ["callback", 'void import("./lib").then(console.log);\n', "a.ts:1"],
    ["then", 'void import("./lib").then((lib) => Object.keys(lib));\n', "a.ts:1"],
    ["re-exported", 'import { lib } from "./ns";\nObject.keys(lib);\n', "a.ts:2"],
    ["through a barrel", 'import * as all from "./star";\nObject.keys(all);\n', "a.ts:2"],
    ["import =", 'import lib = require("./lib");\nObject.keys(lib);\n', "a.ts:2"],
    ["exported constant", 'const lib = await import("./lib");\nexport { lib };\n', "a.ts:2"],
  ])("%s", async (_, text, place) => {
    const barrels = { "ns.ts": 'export * as lib from "./lib";\n', "star.ts": 'export * from "./lib";\n' };
    const report = await traceFoo({ ...barrels, "a.ts": text });
    expect(report.dynamicReach).toBe(true);
    expect(places(report.unresolved)).toContain(place);
  });

  it("does not count a module of which only named parts are used", async () => {
    const text = 'import * as lib from "./lib";\nlib.other;\nlib["other"];\nvoid import("./lib");\n';
    expect(await traceFoo({ "a.ts": text })).toMatchObject({ dynamicReach: false, compilerRefs: [], unresolved: [] });
  });
});

describe("computed loads", () => {
  it.each([
    ["a template", "import(`./plugins/${name}.ts`)"],
    ["path.join", 'require(path.join(__dirname, "plugins", name))'],
    ["__dirname in a template", "require(`${__dirname}/plugins/${name}`)"],
    ["a URL", "import(new URL(`./plugins/${name}`, import.meta.url).href)"],
    ["import.meta.glob", 'import.meta.glob("./plugins/*.ts")'],
    ["import.meta.glob with a list", 'import.meta.glob(["./plugins/**/*.ts", "!**/x.ts"])'],
    ["require.context", 'require.context("./plugins")'],
  ])("%s covers its folder only", async (_, call) => {
    const root = repoWith({ ...LIB, "plugins/one.ts": "export const one = 1;\n", "a.js": `${call};\n` });
    const report = await traceReferences(root, unusedFile("plugins/one.ts"));
    expect(report.dynamicReach).toBe(true);
    expect(places(report.unresolved)).toEqual(["a.js:1"]);
    expect((await traceReferences(root, unusedFile("lib.ts"))).dynamicReach).toBe(false);
  });

  it.each([
    ["nothing is fixed", "require(name)"],
    ["the folder is build output", "import(`../dist/plugins/${name}`)"],
    ["the start is an alias we do not know", "import(`~/plugins/${name}`)"],
  ])("may load any file when %s", async (_, call) => {
    expect((await traceFoo({ "src/a.js": `${call};\n` })).dynamicReach).toBe(true);
  });

  it("reads a long hostile glob up to its first wildcard", async () => {
    const root = repoWith({ "a.js": `import.meta.glob("./plugins/${"*".repeat(150_000)}\\n");\n` });
    const { modules } = await openProject(root);
    expect(modules.computed).toEqual([{ path: "a.js", start: 0, prefix: "./plugins/" }]);
  });

  // Takes well under 1 ms. A regex that tries again from every wildcard takes about 18 s.
  it("cuts a long hostile glob in linear time", () => {
    const glob = `./plugins/${"*".repeat(150_000)}\n`;
    const before = performance.now();
    const start = globStart(glob);
    expect(performance.now() - before).toBeLessThan(1_000);
    expect(start).toBe("./plugins/");
  });

  it("does not reach files when it loads from a package", async () => {
    const files = { "package.json": '{ "name": "t", "dependencies": { "dayjs": "1" } }', "a.js": "import(`dayjs/locale/${name}`);\n" };
    const root = repoWith({ ...LIB, ...files });
    install(root, { dayjs: {} });
    expect((await traceReferences(root, unusedFile("lib.ts"))).dynamicReach).toBe(false);
    expect((await traceReferences(root, unusedDependency("dayjs"))).dynamicReach).toBe(true);
  });
});

describe("a name that the compiler cannot place", () => {
  it.each([
    ["a property of something untyped", "declare const api: any;\napi.foo();\n"],
    ["a property taken out of something untyped", "declare const api: any;\nconst { foo } = api;\n"],
    ["an import that does not resolve", '\nimport { foo } from "~/lib";\n'],
    ["an unresolved module used as a whole", '\nimport * as lib from "~/lib";\nObject.keys(lib);\n'],
    ["an unknown global", "\nfoo();\n"],
    ["a template", "\nconst key = `handlers.foo.${1}`;\n"],
  ])("%s", async (_, text) => {
    expect(places((await traceFoo({ "a.ts": text })).unresolved)).toEqual(["a.ts:2"]);
  });

  it.each([
    ["a template file", "page.vue", "<Page @click='foo' />\n"],
    ["JSON", "config.json", '{ "handler": "lib.foo" }\n'],
    ["a CI workflow", ".github/workflows/ci.yml", "run: node -e 'lib.foo()'\n"],
    ["a declaration of a JavaScript file", "lib.d.ts", "export const foo: number;\n"],
  ])("%s", async (_, path, text) => {
    expect(places((await traceFoo({ [path]: text })).unresolved)).toContain(`${path}:1`);
  });

  it("leaves out other things that merely share the name", async () => {
    const report = await traceFoo({ "a.ts": "const foo = 1;\nconsole.log(foo, { foo: 2 }.foo);\n" });
    expect(report).toMatchObject({ textMatches: [], unresolved: [], compilerRefs: [] });
  });

  it("keeps 50 matches of a very common name, and never none", async () => {
    const files = { "lib.ts": "export const name = 1;\n", "notes.md": "name\n".repeat(80), "z.yaml": "name: 1\n".repeat(80) };
    const report = await traceReferences(repoWith(files), unusedExport("lib.ts", "name"));
    expect(report.textMatches).toHaveLength(50);
    expect(report.unresolved).toHaveLength(50);
  });

  it("says so when the export is not there", async () => {
    const report = await traceReferences(repoWith(LIB), unusedExport("lib.ts", "gone"));
    expect(places(report.unresolved)).toEqual(["lib.ts:1"]);
  });

  it("skips lockfiles and binary files, and hides values in .env files", async () => {
    const report = await traceFoo({
      "yarn.lock": "foo\n",
      "logo.bin": "foo\0\n",
      "big.json": `"foo${" ".repeat(1024 * 1024)}"`,
      ".env.example": "foo=secret\n",
    });
    expect(report.unresolved).toEqual([{ path: ".env.example", line: 1, text: "foo=" }]);
  });
});

describe("files", () => {
  const FILE = { "src/job.ts": "export const run = 1;\n" };
  const traceJob = (files: Record<string, string>) => traceReferences(repoWith({ ...FILE, ...files }), unusedFile("src/job.ts"));

  it.each([
    ["a worker", "src/a.ts", 'new Worker(new URL("./job.ts", import.meta.url));\n'],
    ["a string", "src/a.ts", 'start("job");\n'],
    ["an npm script", "tools/package.json", '{ "scripts": { "job": "node ../src/job.ts" } }\n'],
    ["an alias we cannot resolve", "src/a.ts", 'import { run } from "~/job";\n'],
  ])("named in %s", async (_, path, text) => {
    expect(places((await traceJob({ [path]: text })).unresolved)).toEqual([`${path}:1`]);
  });

  it.each([
    ["a side-effect import", "a.ts", 'import "./job";\n'],
    ["export *", "a.ts", 'export * from "./job.js";\n'],
    ["a JSDoc type", "a.js", '/** @type {import("./job").run} */\nlet x;\n'],
    ["a triple-slash reference", "a.ts", '/// <reference path="job.ts" />\n'],
    ["build output", "a.ts", 'import "../dist/job.js";\n'],
  ])("used by %s", async (_, path, text) => {
    expect(places((await traceJob({ [`src/${path}`]: text })).compilerRefs)).toEqual([`src/${path}:1`]);
  });

  it("ignores variables and other files that share its name", async () => {
    const report = await traceJob({ "lib/job.ts": "", "lib/a.ts": 'import "./job";\nexport const job = 1;\n' });
    expect(report).toMatchObject({ unresolved: [], compilerRefs: [] });
  });

  it("does not decide between variants of one file", async () => {
    const root = repoWith({ "b.ts": "", "b.ios.ts": "", "a.ts": 'import "./b";\n' });
    expect(places((await traceReferences(root, unusedFile("b.ios.ts"))).unresolved)).toEqual(["a.ts:1"]);
  });

  it("does not decide when the file is gone", async () => {
    const report = await traceReferences(repoWith(LIB), unusedFile("gone.ts"));
    expect(places(report.unresolved)).toEqual(["gone.ts:1"]);
  });

  it("looks for an index file by its folder", async () => {
    const root = repoWith({ "jobs/index.ts": "", "a.yaml": "run: ./jobs\n" });
    expect(places((await traceReferences(root, unusedFile("jobs/index.ts"))).unresolved)).toEqual(["a.yaml:1"]);
  });
});

describe("entry points", () => {
  const manifest = (fields: object) => ({ "package.json": JSON.stringify({ name: "t", ...fields }) });

  it.each([
    ["module", { module: "./lib.ts" }],
    ["types", { types: "lib.d.ts" }],
    ["browser", { browser: { "./a.js": "./lib.ts", fs: false } }],
    ["nested conditions", { exports: { "./x": { node: { import: ["./dist/lib.mjs"] } } } }],
    ["a pattern", { exports: { "./*": "./dist/*.js" } }],
    ["bin by string", { bin: "lib.ts" }],
  ])("from %s", async (_, fields) => {
    expect((await traceFoo(manifest(fields))).entryPoint).toBe(true);
  });

  it("follows a namespace that an entry exports", async () => {
    const files = { ...manifest({ main: "main.ts" }), "main.ts": 'export * as lib from "./lib";\n' };
    expect((await traceFoo(files)).entryPoint).toBe(true);
  });

  it("defaults to index.js, as Node does", async () => {
    const root = repoWith({ "packages/a/package.json": '{ "name": "a" }', "packages/a/index.js": "exports.foo = 1;\n" });
    expect((await traceReferences(root, unusedExport("packages/a/index.js", "foo"))).entryPoint).toBe(true);
  });

  it("does not decide when the manifest names a file that cannot be found", async () => {
    const report = await traceFoo(manifest({ main: "./bundle.js" }));
    expect(report.entryPoint).toBe(false);
    expect(places(report.unresolved)).toEqual(["package.json:1"]);
  });

  it("knows a framework's convention files from knip, also when a test imports them", async () => {
    const root = repoWith({
      ...LIB,
      "package.json": '{ "name": "t", "private": true, "dependencies": { "next": "1.0.0" } }',
      "app/api/route.ts": "export const GET = () => 1;\n",
      "app/api/route.test.ts": 'import { GET } from "./route";\nGET();\n',
    });
    expect((await traceReferences(root, unusedExport("app/api/route.ts", "GET"))).entryPoint).toBe(true);
    expect((await traceReferences(root, unusedFile("lib.ts"))).entryPoint).toBe(false);
  });

  it("does not take a used barrel for an entry", async () => {
    const files = { "index.ts": 'import { other } from "./barrel";\nother;\n', "barrel.ts": 'export * from "./lib";\n' };
    expect((await traceFoo(files)).entryPoint).toBe(false);
  });
});

describe("dependencies", () => {
  const manifest = (dependencies: object, more: object = {}) => ({
    "package.json": JSON.stringify({ name: "t", private: true, dependencies, ...more }, undefined, 2),
  });
  const trace = (root: string, name: string) => traceReferences(root, unusedDependency(name));

  it("counts an import of the package for its types, also a scoped one", async () => {
    const root = repoWith({ ...manifest({ "@types/a__b": "1", "@types/node": "1" }), "a.ts": 'import "@a/b/c";\nimport "node:fs";\n' });
    install(root, { "@types/a__b": {}, "@types/node": {} });
    expect(places((await trace(root, "@types/a__b")).compilerRefs)).toEqual(["a.ts:1"]);
    expect(places((await trace(root, "@types/node")).compilerRefs)).toEqual(["a.ts:2"]);
  });

  it.each([
    ["types that may be global", { "@types/jest": "1" }, "@types/jest", {}],
    ["a package that is not installed", { x: "1" }, "x", undefined],
  ])("does not decide on %s", async (_, dependencies, name, installed) => {
    const root = repoWith(manifest(dependencies));
    if (installed) install(root, { [name]: installed });
    expect(places((await trace(root, name)).unresolved)).toEqual(["package.json:5"]);
  });

  it("finds its commands, its short name in config, and the packages that need it as a peer", async () => {
    const files = {
      ...manifest({ compiler: "1", "eslint-plugin-vue": "1", needy: "1", peer: "1" }, { scripts: { build: "cmp -p ." } }),
      ".eslintrc.json": '{ "plugins": ["vue"] }\n',
    };
    const root = repoWith(files);
    const peerDependencies = { peer: "*" };
    install(root, { compiler: { bin: { cmp: "x.js" } }, "eslint-plugin-vue": {}, needy: { peerDependencies }, peer: { bin: "x.js" } });
    expect(places((await trace(root, "compiler")).unresolved)).toEqual(["package.json:11"]);
    expect(places((await trace(root, "eslint-plugin-vue")).unresolved)).toEqual([".eslintrc.json:1"]);
    expect(places((await trace(root, "peer")).unresolved)).toEqual(["package.json:7"]);
  });

  it("knows what compiled code imports by itself", async () => {
    const root = repoWith({
      ...manifest({ react: "1", tslib: "1" }),
      "tsconfig.json": '{ "compilerOptions": { "importHelpers": true } }',
      "a.tsx": "export const a = <p />;\n",
    });
    install(root, { react: {}, tslib: {} });
    expect(places((await trace(root, "react")).unresolved)).toEqual(["package.json:5"]);
    expect(places((await trace(root, "tslib")).unresolved)).toEqual(["package.json:6"]);
  });

  it("sees a computed load in another workspace that does not list the package itself", async () => {
    const root = repoWith({ "a/package.json": '{ "name": "a", "dependencies": { "x": "1" } }', "b/load.js": "require(name);\n" });
    install(root, { x: {} });
    expect((await traceReferences(root, unusedDependency("x", "a/package.json"))).dynamicReach).toBe(true);
  });

  it("does not decide when the manifest is gone", async () => {
    const report = await traceReferences(repoWith(LIB), unusedDependency("x", "gone/package.json"));
    expect(places(report.unresolved)).toEqual(["gone/package.json:1"]);
  });

  it("does not take another package's name for it", async () => {
    const root = repoWith({ ...manifest({ date: "1" }), "a.yaml": "- date-fns\n- my-date\n- '@x/date'\n- $date\n" });
    install(root, { date: {} });
    expect((await trace(root, "date")).textMatches).toEqual([]);
  });
});

describe("the cache", () => {
  it("keeps a repository between traces until it is dropped", async () => {
    const root = repoWith(LIB);
    const project = await openProject(root);
    expect(await openProject(root)).toBe(project);
    dropProject(root);
    expect(await openProject(root)).not.toBe(project);
  });

  it("holds only the repositories used last", async () => {
    const [first, second, third] = [repoWith(LIB), repoWith(LIB), repoWith(LIB)];
    const project = await openProject(first);
    const kept = await openProject(second);
    await openProject(third);
    expect(await openProject(second)).toBe(kept);
    expect(await openProject(first)).not.toBe(project);
  });

  it("sees a file that changed since the last trace", async () => {
    const root = repoWith(LIB);
    const foo = unusedExport("lib.ts", "foo");
    expect((await traceReferences(root, foo)).compilerRefs).toEqual([]);
    writeFiles(root, { "a.ts": 'import { foo } from "./lib";\nfoo;\n' });
    commitAll(root);
    expect((await traceReferences(root, foo)).compilerRefs).toHaveLength(2);
  });
});

it("refuses kinds of findings that it cannot trace", async () => {
  const env = { ...unusedExport(".env.example", "X"), type: "unused-env" as const };
  await expect(traceReferences(repoWith(LIB), env)).rejects.toThrow(/unused-env/);
});
