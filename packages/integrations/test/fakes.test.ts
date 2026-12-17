import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Candidate, type ReferenceReport, findingKey, unitKey } from "@dcd/contracts";
import { type Store, openStore } from "@dcd/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeWorld, Fakes, InfraError, RefusedError, type Unit } from "../src/index.ts";

const repo = "owner/a";
const commit = "a".repeat(40);
const later = "b".repeat(40);

const candidate: Candidate = {
  key: findingKey("unused-export", "src/a.ts", "foo"),
  type: "unused-export",
  path: "src/a.ts",
  symbol: "foo",
  detail: "never imported",
};

const unit: Unit = {
  key: unitKey({ repo, commit }, "src/a.ts", "high"),
  repo,
  commit,
  path: "src/a.ts",
  confidence: "high",
  findings: [candidate],
};

const ref = { path: "src/b.ts", line: 1, text: "foo()" };

let dir: string;
let store: Store;

/** A second call gives what a restarted process would have: the same folder, a new object. */
function open(world: Partial<FakeWorld> = {}): Fakes {
  return new Fakes({ dir: join(dir, "fakes"), store, world: { candidates: [candidate], main: commit, ...world } });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dcd-fakes-"));
  store = openStore(dir);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("state kept across restarts", () => {
  it("remembers calls, failures still to come, main, gates and the clock", async () => {
    const first = open({ gates: ["pending", "passed"] });
    first.fail("scan", { times: 2 });
    await expect(first.scan(repo, commit)).rejects.toThrow(InfraError);
    first.moveMain(later);
    await first.delay(2_000);
    expect(await first.gate(repo, 1)).toBe("pending");

    const second = open({ gates: ["pending", "passed"] });
    await expect(second.scan(repo, commit)).rejects.toThrow(InfraError);
    expect(await second.scan(repo, commit)).toEqual([candidate]);
    expect(await second.headOfMain(repo)).toBe(later);
    expect(await second.gate(repo, 1)).toBe("passed");
    expect(await second.gate(repo, 1)).toBe("passed");
    expect(second.now().getTime() - open().now().getTime()).toBe(0);
    expect(second.now().toISOString()).toBe("2026-12-17T18:30:02.000Z");
    expect(second.calls("scan")).toHaveLength(3);
    expect(second.calls("delay")).toEqual([{ name: "delay", args: ["2000"] }]);
  });

  it("opens one pull request per branch, and marks it ready", async () => {
    const patch = await open().patch(unit);
    const pr = await open().openPr(repo, patch, "body");
    expect(await open().openPr(repo, patch, "body")).toEqual(pr);
    expect(pr).toMatchObject({ number: 1, state: "open" });
    const other = await open().openPr(repo, await open().patch({ ...unit, commit: later }), "body");
    expect(other.number).toBe(2);

    await open().markReady(repo, 1);
    expect(open().prs().map(({ number, draft }) => ({ number, draft }))).toEqual([
      { number: 1, draft: false },
      { number: 2, draft: true },
    ]);
  });
});

describe("a pull request that a person changed", () => {
  it("shows its new state, and an unknown one is an error", async () => {
    const fakes = open();
    await fakes.openPr(repo, await fakes.patch(unit), "body");
    expect(await fakes.pullRequest(repo, 1)).toMatchObject({ number: 1, state: "open" });
    fakes.setPrState(repo, 1, "closed");
    expect(await open().pullRequest(repo, 1)).toMatchObject({ number: 1, state: "closed" });
    await expect(fakes.pullRequest(repo, 2)).rejects.toThrow(/2/);
  });
});

it("finds the pull request of a branch, whatever became of it", async () => {
  const fakes = open();
  const patch = await fakes.patch(unit);
  expect(await fakes.findPr(repo, patch.branch)).toBeUndefined();
  const pr = await fakes.openPr(repo, patch, "body");
  expect(await open().findPr(repo, patch.branch)).toEqual(pr);
  expect(await fakes.findPr("owner/b", patch.branch)).toBeUndefined();
  fakes.setPrState(repo, 1, "closed");
  expect(await fakes.findPr(repo, patch.branch)).toEqual({ ...pr, state: "closed" });
});

describe("hanging", () => {
  it.each([
    ["a step", "survey.scan", (fakes: Fakes) => fakes.onStep("survey", "scan")],
    ["a function, after its effect", "openPr", async (fakes: Fakes) => fakes.openPr(repo, await fakes.patch(unit), "")],
  ])("stays in %s once, and not after a restart", async (_kind, name, run) => {
    const onHang = vi.fn();
    const fakes = new Fakes({ dir, store, world: { candidates: [candidate], main: commit }, onHang });
    fakes.hangIn(name);
    const hung = vi.fn();
    void run(fakes).then(hung);
    await vi.waitFor(() => expect(onHang).toHaveBeenCalledWith(name), { timeout: 20_000 });
    expect(hung).not.toHaveBeenCalled();
    if (name === "openPr") expect(fakes.prs()).toHaveLength(1);

    await run(new Fakes({ dir, store, world: { candidates: [candidate], main: commit }, onHang }));
    expect(onHang).toHaveBeenCalledTimes(1);
  });
});

describe("failing", () => {
  it("throws the kind of error it is told to", async () => {
    const fakes = open();
    fakes.fail("patch", { kind: "refused", message: "touches other files" });
    await expect(fakes.patch(unit)).rejects.toThrow(new RefusedError("touches other files"));
    fakes.fail("patch", { kind: "other", message: "bug" });
    const error = await fakes.patch(unit).catch((thrown: unknown) => thrown);
    expect(error).toEqual(new Error("bug"));
    expect(error).not.toBeInstanceOf(InfraError);
    await expect(fakes.patch(unit)).resolves.toMatchObject({ unitKey: unit.key, baseCommit: commit });
  });
});

describe("answers", () => {
  it("gives the checks of the world, and compares them", async () => {
    const pass = { name: "tests", status: "pass", tests: 2, ms: 1, tail: "" } as const;
    const fakes = open({ baseline: [pass], after: [{ ...pass, status: "fail" }] });
    expect(await fakes.baseline(repo, commit)).toEqual([pass]);
    expect(await fakes.validate(repo, await fakes.patch(unit))).toMatchObject({ ok: false, baseline: [pass] });
    expect(await open().validate(repo, await fakes.patch(unit))).toMatchObject({ ok: true });
  });

  it("gives reports, diffs and code hashes by commit", async () => {
    const fakes = open({
      reports: { [later]: { foo: { compilerRefs: [ref] } } },
      diffs: { [later]: "other" },
      codeHashes: { [later]: "hash2" },
    });
    expect((await fakes.references(repo, commit, candidate)).compilerRefs).toEqual([]);
    expect((await fakes.references(repo, later, candidate)).compilerRefs).toEqual([ref]);
    expect((await fakes.patch({ ...unit, commit: later })).diff).toBe("other");
    expect(await fakes.codeHash(repo, commit, candidate)).not.toBe("hash2");
    expect(await fakes.codeHash(repo, later, candidate)).toBe("hash2");
  });

  it("reads decisions from the store", () => {
    expect(open().decision(unit.key)).toBeUndefined();
    store.decide(unit.key, "approved", "2026-12-17T18:30:00.000Z");
    expect(open().decision(unit.key)).toBe("approved");
  });
});

describe("score", () => {
  const report: ReferenceReport = {
    key: candidate.key,
    compilerRefs: [],
    textMatches: [],
    testOnly: false,
    dynamicReach: false,
    entryPoint: false,
    unresolved: [],
  };
  const fine = { summary: "", objections: [], cap: null };

  it.each([
    ["high", {}, fine, true],
    ["medium", {}, fine, false],
    ["medium", { testOnly: true }, fine, true],
    ["medium", {}, { ...fine, objections: ["maybe"] }, true],
    ["low", {}, null, true],
    ["low", { unresolved: [ref] }, { ...fine, cap: "high" as const }, true],
    ["low", {}, { ...fine, cap: "low" as const }, true],
    [null, { compilerRefs: [ref] }, fine, true],
  ])("is %s for %o with the opinion %o and tests: %s", (confidence, extra, opinion, hasTests) => {
    const verdict = open().score({ ...report, ...extra }, candidate, opinion, { hasTests });
    expect(verdict).toMatchObject({ confidence, status: confidence ? "dead" : "kept" });
  });
});
