import { ReferenceReport } from "@dcd/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { traceReferences } from "../src/index.ts";
import {
  fixtureRepo,
  install,
  places,
  removeRepos,
  unusedDependency,
  unusedExport,
  unusedFile,
} from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterAll(removeRepos);

const NOTHING = {
  compilerRefs: [],
  textMatches: [],
  unresolved: [],
  testOnly: false,
  dynamicReach: false,
  entryPoint: false,
};

describe("look-alikes", () => {
  let root: string;
  const trace = (path: string, symbol: string) => traceReferences(root, unusedExport(`src/${path}`, symbol));

  beforeAll(() => {
    root = fixtureRepo("look-alikes");
    install(root, { "dead-dependency": {}, "script-only-tool": {}, "used-dependency": {}, vitest: {} });
  });

  it("finds nothing for a dead export that only calls itself", async () => {
    const report = await trace("helpers.ts", "deadFn");
    expect(report).toMatchObject(NOTHING);
    expect(ReferenceReport.parse(report)).toEqual(report);
  });

  it.each([
    ["type", "helpers.ts", "DeadType"],
    ["component", "widget.tsx", "DeadWidget"],
  ])("finds nothing for a dead %s", async (_, path, symbol) => {
    expect(await trace(path, symbol)).toMatchObject(NOTHING);
  });

  it("finds nothing for a dead file", async () => {
    expect(await traceReferences(root, unusedFile("src/orphan.ts"))).toMatchObject(NOTHING);
  });

  it("finds nothing for a dead dependency", async () => {
    expect(await traceReferences(root, unusedDependency("dead-dependency"))).toMatchObject(NOTHING);
  });

  it("sees a name used only through a string", async () => {
    const report = await trace("actions.ts", "fooBar");
    expect(report.compilerRefs).toEqual([]);
    expect(report.textMatches).toHaveLength(1);
    expect(report.unresolved).toEqual([
      { path: "src/registry.ts", line: 4, text: 'return registry["fooBar"]?.();' },
    ]);
  });

  it("sees that a computed import can reach a file and its exports", async () => {
    expect((await trace("plugins/a.ts", "pluginA")).dynamicReach).toBe(true);
    expect((await traceReferences(root, unusedFile("src/plugins/a.ts"))).dynamicReach).toBe(true);
    expect((await trace("helpers.ts", "deadFn")).dynamicReach).toBe(false);
  });

  it("follows a re-export to its use, but does not count the re-export itself", async () => {
    expect(places((await trace("helpers.ts", "viaBarrel")).compilerRefs)).toEqual(["src/index.ts:3", "src/index.ts:11"]);
    expect(await trace("helpers.ts", "deadThroughBarrel")).toMatchObject(NOTHING);
  });

  it("lists the re-exports in other files, which go with a dead export", async () => {
    const report = await trace("helpers.ts", "deadThroughBarrel");
    expect(places(report.reexports ?? []).map((place) => place.split(":")[0])).toEqual(["src/barrel.ts"]);
    expect(ReferenceReport.parse(report)).toEqual(report);
    expect(await trace("helpers.ts", "deadFn")).not.toHaveProperty("reexports");
  });

  it.each([
    ["exports", "public-api.ts", "publicApi"],
    ["main, built from source", "index.ts", "start"],
    ["main, through a re-export", "helpers.ts", "throughEntry"],
    ["bin", "cli.ts", "fromBin"],
  ])("knows an entry point from package.json %s", async (_, path, symbol) => {
    expect((await trace(path, symbol)).entryPoint).toBe(true);
  });

  it("sees a file named in a config file", async () => {
    const report = await traceReferences(root, unusedFile("src/from-config.ts"));
    expect(report.entryPoint).toBe(true);
    expect(places(report.unresolved)).toEqual(["vitest.config.ts:1"]);
  });

  it("sees a component used in JSX", async () => {
    expect(places((await trace("widget.tsx", "Widget")).compilerRefs)).toEqual(["src/page.tsx:1", "src/page.tsx:4"]);
  });

  it("resolves the target's own path aliases", async () => {
    expect((await trace("aliased.ts", "aliased")).compilerRefs).toHaveLength(2);
    expect((await traceReferences(root, unusedFile("src/aliased.ts"))).compilerRefs).toHaveLength(1);
  });

  it("marks an export that only tests use, whatever the test is called", async () => {
    const report = await trace("helpers.ts", "onlyTested");
    expect(report).toMatchObject({ testOnly: true, unresolved: [] });
    expect(places(report.compilerRefs)).toEqual(["test/helpers.test.ts:1", "test/helpers.test.ts:6"]);
    expect(places(report.textMatches)).toEqual(["test/helpers.test.ts:5"]);
  });

  it.each([
    ["a comment", "onlyInComment", "src/helpers.ts:23"],
    ["markdown", "onlyInProse", "README.md:3"],
    ["a YAML comment", "namedInYamlComment", "config/handlers.yaml:1"],
  ])("lists a mention in %s without calling it unresolved", async (_, symbol, place) => {
    const report = await trace("helpers.ts", symbol);
    expect(places(report.textMatches)).toEqual([place]);
    expect(report.unresolved).toEqual([]);
  });

  it("does not rule out a name in a YAML file", async () => {
    expect(places((await trace("helpers.ts", "namedInYaml")).unresolved)).toEqual(["config/handlers.yaml:3"]);
  });

  it("sees a dependency named only in an npm script", async () => {
    const report = await traceReferences(root, unusedDependency("script-only-tool"));
    expect(report.compilerRefs).toEqual([]);
    expect(places(report.unresolved)).toEqual(["package.json:12"]);
  });

  it("sees a dependency imported by a subpath", async () => {
    const report = await traceReferences(root, unusedDependency("used-dependency"));
    expect(places(report.compilerRefs)).toEqual(["src/index.ts:1"]);
  });
});

describe("a monorepo", () => {
  let root: string;

  beforeAll(() => {
    root = fixtureRepo("monorepo");
    install(root, { "shared-dependency": {} });
  });

  it("follows an import of another workspace to its source, though the import names build output", async () => {
    const tools = "packages/lib/src/tools.ts";
    expect(places((await traceReferences(root, unusedFile(tools))).compilerRefs)).toEqual(["packages/app/src/index.ts:2"]);
    const report = await traceReferences(root, unusedExport(tools, "usedAcrossWorkspaces"));
    expect(places(report.compilerRefs)).toEqual(["packages/app/src/index.ts:2", "packages/app/src/index.ts:5"]);
  });

  it("reads each workspace's own tsconfig, where the same alias means different folders", async () => {
    const inApp = await traceReferences(root, unusedFile("packages/app/src/local.ts"));
    const inLib = await traceReferences(root, unusedFile("packages/lib/src/internal.ts"));
    expect(places(inApp.compilerRefs)).toEqual(["packages/app/src/index.ts:3"]);
    expect(places(inLib.compilerRefs)).toEqual(["packages/lib/src/tools.ts:1"]);
  });

  it("finds a dead export", async () => {
    const report = await traceReferences(root, unusedExport("packages/lib/src/internal.ts", "deadInLib"));
    expect(report).toMatchObject(NOTHING);
  });

  it("counts a dependency's imports only for the workspace that declares it", async () => {
    const trace = (workspace: string) =>
      traceReferences(root, unusedDependency("shared-dependency", `packages/${workspace}/package.json`));
    expect(places((await trace("app")).compilerRefs)).toEqual(["packages/app/src/index.ts:1"]);
    expect(await trace("lib")).toMatchObject(NOTHING);
  });
});

describe("CommonJS", () => {
  let root: string;
  const trace = (path: string, symbol: string) => traceReferences(root, unusedExport(path, symbol));

  beforeAll(() => {
    root = fixtureRepo("commonjs");
  });

  it("follows require with destructuring and with property access", async () => {
    expect(places((await trace("lib/object.js", "destructured")).compilerRefs)).toContain("index.js:1");
    expect(places((await trace("lib/named.js", "viaProperty")).compilerRefs)).toContain("index.js:4");
    expect(places((await traceReferences(root, unusedFile("lib/named.js"))).compilerRefs)).toEqual(["index.js:2"]);
  });

  it.each([
    ["module.exports", "lib/object.js", "deadInObject"],
    ["exports", "lib/named.js", "deadNamed"],
  ])("finds a dead name on %s", async (_, path, symbol) => {
    expect(await trace(path, symbol)).toMatchObject(NOTHING);
  });

  it("treats what main exports as an entry point", async () => {
    expect((await trace("index.js", "default")).entryPoint).toBe(true);
  });
});
