import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  ActivityEvent,
  Agent,
  AuditDecision,
  Candidate,
  CheckResult,
  Confidence,
  FindingType,
  GateStatus,
  Opinion,
  Patch,
  Ref,
  ReferenceReport,
  ValidationReport,
  Verdict,
  findingKey,
  unitKey,
} from "../src/index.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";

const ref: Ref = { path: "src/a.ts", line: 1, text: "export const foo = 1;" };

const candidate: Candidate = {
  key: findingKey("unused-export", "src/a.ts", "foo"),
  type: "unused-export",
  path: "src/a.ts",
  symbol: "foo",
  line: 1,
  detail: "foo is exported and never imported",
};

const report: ReferenceReport = {
  key: candidate.key,
  compilerRefs: [],
  textMatches: [ref],
  testOnly: false,
  dynamicReach: false,
  entryPoint: false,
  unresolved: [],
};

const opinion: Opinion = { summary: "No callers found", objections: [], cap: null };

const verdict: Verdict = { key: candidate.key, status: "dead", confidence: "high", reasons: ["no references"] };

const check: CheckResult = { name: "tests", status: "pass", tests: 0, ms: 0, tail: "" };

const validation: ValidationReport = { ok: true, baseline: [check], after: [check] };

const patch: Patch = {
  unitKey: unitKey("src/a.ts", "high"),
  branch: `dead-code/${unitKey("src/a.ts", "high")}-0123456`,
  baseCommit: commit,
  commit,
  files: ["src/a.ts"],
  diff: "-export const foo = 1;",
  added: 0,
  removed: 1,
  tirionSession: "session-1",
  vortex: "not-available",
};

const audit: AuditDecision = { approved: true, reasons: [] };

const event: ActivityEvent = {
  id: "e1",
  ts: "2026-12-17T18:30:00.000Z",
  shiftId: "s1",
  repo: "owner/name",
  agent: "scout",
  kind: "scan",
  message: "Scan finished",
  ref: candidate.key,
  threadId: "survey:owner/name",
};

const enums: [string, z.ZodType, string[]][] = [
  [
    "FindingType",
    FindingType,
    ["unused-file", "unused-export", "unused-dependency", "unused-env", "unreachable-route", "abandoned-flag"],
  ],
  ["Confidence", Confidence, ["high", "medium", "low"]],
  ["Agent", Agent, ["scout", "archaeologist", "investigator", "cleaner", "test-engineer", "auditor", "system"]],
  ["GateStatus", GateStatus, ["passed", "failed", "pending", "not-analysed"]],
];

const objects: [string, z.ZodType, object][] = [
  ["Ref", Ref, ref],
  ["Candidate", Candidate, candidate],
  ["ReferenceReport", ReferenceReport, report],
  ["Opinion", Opinion, opinion],
  ["Verdict", Verdict, verdict],
  ["CheckResult", CheckResult, check],
  ["ValidationReport", ValidationReport, validation],
  ["Patch", Patch, patch],
  ["AuditDecision", AuditDecision, audit],
  ["ActivityEvent", ActivityEvent, event],
];

/** Where each problem was found, so a test fails if the value is rejected for some other reason. */
function problemPaths(schema: z.ZodType, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe.each(enums)("%s", (_name, schema, values) => {
  it.each(values)("accepts %s", (value) => {
    expect(schema.parse(value)).toBe(value);
  });

  it("rejects any other value", () => {
    expect(schema.safeParse("something-else").success).toBe(false);
  });
});

describe.each(objects)("%s", (_name, schema, valid) => {
  it("accepts a valid object unchanged", () => {
    expect(schema.parse(valid)).toEqual(valid);
  });

  it("rejects an unknown key", () => {
    const result = schema.safeParse({ ...valid, extra: 1 });
    expect(result.error?.issues).toMatchObject([{ code: "unrecognized_keys", keys: ["extra"] }]);
  });
});

describe("field rules", () => {
  const badCommits = [commit.slice(1), `${commit}0`, commit.toUpperCase(), "main"];
  const badKeys = ["0123456789a", "0123456789abc", "0123456789AB", "0123456789ag", "0123456789ab\n"];
  const badCounts = [-1, 1.5];
  const badLines = [0, -1, 1.5];

  const rules: [string, z.ZodType, object, string, unknown[]][] = [
    ["Ref", Ref, ref, "line", badLines],
    ["Candidate", Candidate, candidate, "line", badLines],
    ["Candidate", Candidate, candidate, "key", badKeys],
    ["ReferenceReport", ReferenceReport, report, "key", badKeys],
    ["Verdict", Verdict, verdict, "key", badKeys],
    ["CheckResult", CheckResult, check, "tests", badCounts],
    ["CheckResult", CheckResult, check, "ms", [-1]],
    ["Patch", Patch, patch, "unitKey", badKeys],
    ["Patch", Patch, patch, "baseCommit", badCommits],
    ["Patch", Patch, patch, "commit", badCommits],
    ["Patch", Patch, patch, "added", badCounts],
    ["Patch", Patch, patch, "removed", badCounts],
    [
      "ActivityEvent",
      ActivityEvent,
      event,
      "ts",
      ["2026-12-17T18:30:00", "2026-12-18T00:00:00+05:30", "2026-12-17", "2026-13-17T18:30:00Z", "yesterday"],
    ],
  ];

  const cases = rules.flatMap(([name, schema, valid, field, values]) =>
    values.map((value) => ({ name, schema, valid, field, value })),
  );

  it.each(cases)("$name rejects $field $value", ({ schema, valid, field, value }) => {
    expect(problemPaths(schema, { ...valid, [field]: value })).toEqual([field]);
  });

  it("rejects an unknown key in a nested object", () => {
    expect(problemPaths(ReferenceReport, { ...report, unresolved: [{ ...ref, extra: 1 }] })).toEqual(["unresolved.0"]);
  });
});

describe("optional fields", () => {
  const optional: [string, z.ZodType, object, string][] = [
    ["Candidate", Candidate, candidate, "line"],
    ["CheckResult", CheckResult, check, "tests"],
    ["ActivityEvent", ActivityEvent, event, "repo"],
    ["ActivityEvent", ActivityEvent, event, "ref"],
    ["ActivityEvent", ActivityEvent, event, "threadId"],
  ];

  it.each(optional)("%s may leave out a field but not set it to undefined", (_name, schema, valid, field) => {
    const without = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== field));
    expect(schema.parse(without)).toEqual(without);
    expect(problemPaths(schema, { ...valid, [field]: undefined })).toEqual([field]);
  });
});

describe("Verdict status and confidence", () => {
  it.each(["high", "medium", "low"])("accepts dead with %s confidence", (confidence) => {
    expect(Verdict.safeParse({ ...verdict, confidence }).success).toBe(true);
  });

  it("accepts kept without confidence", () => {
    expect(Verdict.safeParse({ ...verdict, status: "kept", confidence: null }).success).toBe(true);
  });

  it("rejects dead without confidence", () => {
    expect(problemPaths(Verdict, { ...verdict, confidence: null })).toEqual(["confidence"]);
  });

  it("rejects kept with confidence", () => {
    expect(problemPaths(Verdict, { ...verdict, status: "kept" })).toEqual(["confidence"]);
  });
});

describe("Opinion cap", () => {
  it.each(["high", "medium", "low"])("accepts %s", (cap) => {
    expect(Opinion.safeParse({ ...opinion, cap }).success).toBe(true);
  });
});
