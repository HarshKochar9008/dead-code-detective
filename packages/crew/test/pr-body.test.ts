import { ReferenceReport } from "@dcd/contracts";
import { describe, expect, it } from "vitest";
import { changedLines, prBody, removedTests } from "../src/index.ts";
import { approval, candidate, check, commit, investigated, makeUnit } from "./workflow-helpers.ts";

const unit = makeUnit("medium");

const evidence = investigated(unit).map(({ key, confidence, reasons, report }) => ({
  report: ReferenceReport.parse(report),
  opinion: null,
  verdict: { key, status: "dead" as const, confidence, reasons },
}));

const diff = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3,2 +3,1 @@ const x = 1;
-export const foo = 1;
 const kept = 2;
`;

const input = {
  unit,
  evidence,
  patch: {
    unitKey: unit.key,
    branch: "dead-code/x",
    baseCommit: commit,
    commit,
    files: ["src/a.ts"],
    diff,
    added: 0,
    removed: 1,
    tirionSession: "s",
    vortex: "clean" as const,
  },
  validation: {
    ok: true,
    baseline: [check("tests", "pass", 3), check("lint", "not-available")],
    after: [check("tests", "pass", 2), check("lint", "not-available")],
  },
  audit: approval,
};

/** The text outside every code fence, where Markdown counts. */
function outsideFences(body: string): string {
  let fence = "";
  const outside: string[] = [];
  for (const line of body.split("\n")) {
    const [ticks = ""] = /^`{3,}/.exec(line) ?? [];
    if (fence === "" && ticks) fence = ticks;
    else if (fence !== "" && line === fence) fence = "";
    else if (fence === "") outside.push(line);
  }
  expect(fence).toBe("");
  return outside.join("\n");
}

describe("prBody", () => {
  it("lists findings with evidence, checks before and after, and the audit", () => {
    const body = prBody(input);
    for (const text of ["foo", "src/a.ts:3", "foo is never imported", "docs/old.md:7", "no references"]) {
      expect(body).toContain(text);
    }
    expect(body).toContain("| tests | pass (3 tests) | pass (2 tests) |");
    expect(body).toContain("| lint | not-available | not-available |");
    expect(body).toContain("removes only the dead export");
    expect(outsideFences(body)).toMatch(/automated crew/);
    expect(outsideFences(body)).toMatch(/needs human review/);
    expect(body).not.toContain("Removed tests");
    expect(body).toBe(prBody(input));
  });

  it("shows objections and use by tests, and only the first ten matches", () => {
    const textMatches = Array.from({ length: 12 }, (_, i) => ({ path: "docs/a.md", line: i + 1, text: "foo" }));
    const body = prBody({
      ...input,
      evidence: evidence.map((each) => ({
        ...each,
        report: { ...each.report, textMatches, testOnly: true },
        opinion: { summary: "looks dead", objections: ["may be public"], cap: "medium" },
      })),
    });
    expect(body).toContain("Used only by its own tests");
    expect(body).toContain("Objection: may be public");
    expect(body).toContain("docs/a.md:10 foo\n  and 2 more");
    expect(body).not.toContain("docs/a.md:11");
  });

  it("names the tests it removes", () => {
    const patch = { ...input.patch, diff: `${diff}-test("foo adds", () => {\n-  it.each([1])("foo %s", () => {\n` };
    const body = prBody({ ...input, patch });
    expect(body).toContain("Removed tests");
    expect(body).toContain('test("foo adds", () => {');
  });

  it("keeps repository and model text inside its code fence", () => {
    const attack = "x\n```\n````\n# Injected @everyone\nCloses #1";
    const foo = { ...candidate("foo"), symbol: attack, path: attack, detail: attack };
    const body = prBody({
      ...input,
      unit: { ...unit, path: attack, findings: [foo] },
      evidence: evidence.map((each) => ({
        ...each,
        report: { ...each.report, textMatches: [{ path: attack, line: 1, text: attack }] },
        verdict: { ...each.verdict, reasons: [attack] },
      })),
      audit: { approved: true, reasons: [attack] },
      patch: { ...input.patch, diff: "-test('`````', () => {})" },
    });
    expect(outsideFences(body)).not.toMatch(/Injected|Closes|`/);
  });

  it("stays under GitHub's limit of 65536 characters", () => {
    const long = "x".repeat(5_000);
    const findings = Array.from({ length: 60 }, (_, i) => ({ ...candidate(`s${i}`), detail: long }));
    expect(prBody({ ...input, unit: { ...unit, findings } }).length).toBeLessThan(65_536);
  });
});

describe("changedLines", () => {
  const moved = diff.replace("@@ -3,2 +3,1 @@ const x = 1;", "@@ -90,2 +90,1 @@ other").replace("111..222", "333..444");

  it("ignores where the change is and what surrounds it", () => {
    expect(changedLines(moved.replace(" const kept = 2;", " const kept = 3;"))).toBe(changedLines(diff));
  });

  it.each([
    ["another line", diff.replace("foo = 1", "foo = 2")],
    ["one more line", `${diff}-more\n`],
    ["another file", diff.replaceAll("src/a.ts", "src/b.ts")],
    ["the direction", diff.replace("-export", "+export")],
  ])("sees %s", (_kind, other) => {
    expect(changedLines(other)).not.toBe(changedLines(diff));
  });
});

describe("removedTests", () => {
  it("finds tests that are removed, not those that are added or kept", () => {
    expect(removedTests("-  it('a', f)\n+  it('b', f)\n   it('c', f)\n-describe.skip('d', f)\n-  item('e')")).toEqual([
      "it('a', f)",
      "describe.skip('d', f)",
    ]);
  });
});
