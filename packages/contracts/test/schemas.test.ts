import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  ActivityEvent,
  Agent,
  AuditDecision,
  Candidate,
  CheckResult,
  Command,
  Confidence,
  FindingRow,
  FindingType,
  GateStatus,
  Opinion,
  Patch,
  PrRow,
  Ref,
  ReferenceReport,
  Shift,
  SurveyRow,
  UnitRow,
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

const unit = unitKey({ repo: "owner/name", commit }, "src/a.ts", "high");

const patch: Patch = {
  unitKey: unit,
  branch: `dead-code/${unit}-0123456`,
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

const findingRow: FindingRow = {
  ...candidate,
  repo: "owner/name",
  commit,
  codeHash: "hash1",
  status: "dead",
  confidence: "high",
  reasons: ["no references"],
  report,
  opinion,
  unitKey: unit,
  updatedAt: event.ts,
};

const unitRow: UnitRow = {
  key: unit,
  repo: "owner/name",
  commit,
  path: "src/a.ts",
  confidence: "high",
  findingKeys: [candidate.key],
  state: "done",
  outcome: "pr-opened",
  reason: "all checks passed",
  patch,
  validation,
  audit,
  updatedAt: event.ts,
};

const prRow: PrRow = {
  repo: "owner/name",
  number: 1,
  url: "https://github.com/owner/name/pull/1",
  unitKey: unit,
  branch: patch.branch,
  state: "open",
  draft: true,
  gate: "pending",
  updatedAt: event.ts,
};

const surveyRow: SurveyRow = {
  repo: "owner/name",
  commit,
  baseline: [check],
  reportOnly: false,
  hasTests: true,
  candidates: 1,
  finishedAt: event.ts,
};

const shift: Shift = {
  id: "2026-12-17_night.1",
  repos: ["owner/name"],
  startedAt: event.ts,
  endsAt: "2026-12-18T01:30:00.000Z",
  endedAt: null,
};

const command: Command = {
  id: 1,
  kind: "start",
  payload: { repos: ["owner/name"], options: { hours: 7, dry: null } },
  createdAt: event.ts,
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
  ["FindingRow", FindingRow, findingRow],
  ["UnitRow", UnitRow, unitRow],
  ["PrRow", PrRow, prRow],
  ["SurveyRow", SurveyRow, surveyRow],
  ["Shift", Shift, shift],
  ["Command", Command, command],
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
  const badShiftIds = ["", ".", "..", "../s1", "a/b", "a\\b", "a b", "s1\n", "s1\0", "é"];
  const badTimes = ["2026-12-17T18:30:00", "2026-12-18T00:00:00+05:30", "yesterday"];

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
    ["ActivityEvent", ActivityEvent, event, "shiftId", badShiftIds],
    ["FindingRow", FindingRow, findingRow, "key", badKeys],
    ["FindingRow", FindingRow, findingRow, "commit", badCommits],
    ["FindingRow", FindingRow, findingRow, "line", badLines],
    ["FindingRow", FindingRow, findingRow, "status", ["alive"]],
    ["FindingRow", FindingRow, findingRow, "unitKey", badKeys],
    ["FindingRow", FindingRow, findingRow, "updatedAt", badTimes],
    ["UnitRow", UnitRow, unitRow, "key", badKeys],
    ["UnitRow", UnitRow, unitRow, "commit", badCommits],
    ["UnitRow", UnitRow, unitRow, "confidence", [null]],
    ["UnitRow", UnitRow, unitRow, "state", ["parked"]],
    ["UnitRow", UnitRow, unitRow, "outcome", ["merged"]],
    ["UnitRow", UnitRow, unitRow, "updatedAt", badTimes],
    ["PrRow", PrRow, prRow, "number", badLines],
    ["PrRow", PrRow, prRow, "url", ["not a url"]],
    ["PrRow", PrRow, prRow, "unitKey", badKeys],
    ["PrRow", PrRow, prRow, "state", ["draft"]],
    ["PrRow", PrRow, prRow, "updatedAt", badTimes],
    ["SurveyRow", SurveyRow, surveyRow, "commit", badCommits],
    ["SurveyRow", SurveyRow, surveyRow, "candidates", badCounts],
    ["SurveyRow", SurveyRow, surveyRow, "finishedAt", badTimes],
    ["Shift", Shift, shift, "id", badShiftIds],
    ["Shift", Shift, shift, "startedAt", badTimes],
    ["Shift", Shift, shift, "endsAt", badTimes],
    ["Shift", Shift, shift, "endedAt", badTimes],
    ["Command", Command, command, "id", badLines],
    ["Command", Command, command, "kind", ["pause"]],
    ["Command", Command, command, "payload", [null, [], "text"]],
    ["Command", Command, command, "createdAt", badTimes],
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
    ["FindingRow", FindingRow, findingRow, "line"],
    ["FindingRow", FindingRow, findingRow, "report"],
    ["FindingRow", FindingRow, findingRow, "opinion"],
    ["FindingRow", FindingRow, findingRow, "unitKey"],
    ["UnitRow", UnitRow, unitRow, "outcome"],
    ["UnitRow", UnitRow, unitRow, "reason"],
    ["UnitRow", UnitRow, unitRow, "patch"],
    ["UnitRow", UnitRow, unitRow, "validation"],
    ["UnitRow", UnitRow, unitRow, "audit"],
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
