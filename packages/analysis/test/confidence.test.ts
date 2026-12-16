import { type Candidate, type FindingType, type Opinion, type Ref, type ReferenceReport, Verdict } from "@dcd/contracts";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { Integrations } from "../../integrations/src/types.ts";
import { codeHash, score } from "../src/index.ts";
import { candidate } from "./helpers.ts";

const ref = (path: string, line = 12, text = "code"): Ref => ({ path, line, text });
const agrees: Opinion = { summary: "fine", objections: [], cap: null };

interface Row {
  report?: Partial<ReferenceReport>;
  type?: FindingType;
  opinion?: Opinion | null;
  hasTests?: boolean;
}

function verdict({ report, type = "unused-export", opinion = agrees, hasTests = true }: Row): Verdict {
  const found: Candidate = candidate(type, "src/a.ts", "foo");
  const nothing = { compilerRefs: [], textMatches: [], unresolved: [], testOnly: false, dynamicReach: false, entryPoint: false };
  return Verdict.parse(score({ key: found.key, ...nothing, ...report }, found, opinion, { hasTests }));
}

const inTest = { compilerRefs: [ref("a.test.ts")], testOnly: true };
const asText = { textMatches: [ref("src/x.ts")], unresolved: [ref("src/x.ts")] };

describe("each rule", () => {
  it.each<[string, Row, Verdict["confidence"], string]>([
    ["a reference outside tests", { report: { compilerRefs: [ref("src/b.ts", 3)] } }, null, "It is used in src/b.ts:3"],
    ["an entry point", { report: { entryPoint: true } }, null, "It is an entry point, so code outside this repository or a framework may use it"],
    ["unresolved text", { report: asText }, "low", "Its name appears as text in src/x.ts:12"],
    ["an unresolved place", { report: { unresolved: [ref("a.ts", 1, "f(lib)")] } }, "low", "It may be used without its name appearing, see a.ts:1"],
    ["dynamic reach", { report: { dynamicReach: true } }, "low", "Code that picks modules or exports while running could reach it"],
    ["no opinion", { opinion: null }, "low", "The investigator gave no usable opinion"],
    ["tests only", { report: inTest }, "medium", "Only tests use it, in a.test.ts:12"],
    ["no tests", { hasTests: false }, "medium", "The repository has no passing tests that would notice a mistake"],
    ["an environment variable", { type: "unused-env" }, "medium", "An environment variable may be used from outside this repository"],
    ["a route", { type: "unreachable-route" }, "medium", "A route may be used from outside this repository"],
    ["a flag", { type: "abandoned-flag" }, "medium", "A feature flag may be used from outside this repository"],
    ["nothing found", {}, "high", "No references found by the TypeScript compiler"],
    ["a lower cap", { opinion: { ...agrees, cap: "medium" } }, "medium", "The investigator limited the confidence to medium"],
    ["an objection", { opinion: { ...agrees, objections: ["a plugin API"] } }, "medium", "The investigator objects: a plugin API"],
  ])("%s", (_, row, confidence, reason) => {
    expect(verdict(row)).toMatchObject({ status: confidence === null ? "kept" : "dead", confidence });
    expect(verdict(row).reasons).toContain(reason);
  });
});

describe("the order of the rules", () => {
  it.each<[string, Row, Verdict["confidence"]]>([
    ["a real reference beats everything", { report: { ...asText, compilerRefs: [ref("b.ts")] }, opinion: null }, null],
    ["an entry point beats unresolved text", { report: { ...asText, entryPoint: true } }, null],
    ["unresolved text beats use in tests only", { report: { ...inTest, ...asText } }, "low"],
    ["a missing opinion beats missing tests", { opinion: null, hasTests: false }, "low"],
  ])("%s", (_, row, confidence) => {
    expect(verdict(row).confidence).toBe(confidence);
  });
});

describe("an opinion never raises confidence", () => {
  it.each<[string, Row, Verdict["confidence"]]>([
    ["cap high on a low finding", { report: asText, opinion: { ...agrees, cap: "high" } }, "low"],
    ["cap high on a medium finding", { hasTests: false, opinion: { ...agrees, cap: "high" } }, "medium"],
    ["cap medium on a low finding", { report: asText, opinion: { ...agrees, cap: "medium" } }, "low"],
    ["cap low with an objection", { opinion: { summary: "", objections: ["x"], cap: "low" } }, "low"],
    ["an objection to a low finding", { report: asText, opinion: { ...agrees, objections: ["x"] } }, "low"],
    ["a cap on something that is kept", { report: { entryPoint: true }, opinion: { ...agrees, cap: "high" } }, null],
  ])("%s", (_, row, confidence) => {
    expect(verdict(row).confidence).toBe(confidence);
    expect(verdict(row).reasons).not.toContain("The investigator limited the confidence to high");
  });
});

describe("reasons", () => {
  it("mentions prose without lowering the score", () => {
    const result = verdict({ report: { textMatches: [ref("README.md", 3)] } });
    expect(result.confidence).toBe("high");
    expect(result.reasons).toContain("Comments, documentation or test titles mention it, in README.md:3, which is not a use");
  });

  it("gives one for every rule that applied", () => {
    const report = { ...asText, dynamicReach: true };
    expect(verdict({ report, opinion: null, hasTests: false }).reasons).toHaveLength(5);
  });

  it("names three places and counts the rest", () => {
    const many = Array.from({ length: 5 }, (_, index) => ref("b.ts", index + 1));
    expect(verdict({ report: { compilerRefs: many } }).reasons).toEqual(["It is used in b.ts:1, b.ts:2, b.ts:3 and 2 more places"]);
    expect(verdict({ report: { compilerRefs: many.slice(0, 4) } }).reasons[0]).toMatch(/and 1 more place$/);
  });

  it("does not claim an exact count when the list was cut off", () => {
    const many = Array.from({ length: 50 }, (_, index) => ref("b.ts", index + 1));
    expect(verdict({ report: { textMatches: many, unresolved: many } }).reasons[1]).toMatch(/and at least 47 more places$/);
  });
});

it("has the shape that the integrations need", () => {
  expectTypeOf(score).toEqualTypeOf<Integrations["score"]>();
  expectTypeOf(codeHash).returns.toEqualTypeOf<ReturnType<Integrations["codeHash"]>>();
});
