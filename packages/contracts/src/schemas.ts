import { z } from "zod";

export const Key = z.string().regex(/^[0-9a-f]{12}$/);
export type Key = z.infer<typeof Key>;

export const Commit = z.string().regex(/^[0-9a-f]{40}$/);
export type Commit = z.infer<typeof Commit>;

export const Timestamp = z.iso.datetime();
export type Timestamp = z.infer<typeof Timestamp>;

/** Names a folder under `runs/`, so it must not be able to point anywhere else. */
export const ShiftId = z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]+$/);
export type ShiftId = z.infer<typeof ShiftId>;

const Line = z.int().positive();
const Count = z.int().nonnegative();

export const FindingType = z.enum([
  "unused-file",
  "unused-export",
  "unused-dependency",
  "unused-env",
  "unreachable-route",
  "abandoned-flag",
]);
export type FindingType = z.infer<typeof FindingType>;

export const Confidence = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof Confidence>;

export const Agent = z.enum([
  "scout",
  "archaeologist",
  "investigator",
  "cleaner",
  "test-engineer",
  "auditor",
  "system",
]);
export type Agent = z.infer<typeof Agent>;

export const Ref = z.strictObject({ path: z.string(), line: Line, text: z.string() });
export type Ref = z.infer<typeof Ref>;

export const Candidate = z.strictObject({
  key: Key,
  type: FindingType,
  path: z.string(),
  symbol: z.string(),
  line: Line.exactOptional(),
  detail: z.string(),
});
export type Candidate = z.infer<typeof Candidate>;

export const ReferenceReport = z.strictObject({
  key: Key,
  compilerRefs: z.array(Ref),
  textMatches: z.array(Ref),
  testOnly: z.boolean(),
  dynamicReach: z.boolean(),
  entryPoint: z.boolean(),
  /** Where other files only pass it on. They are not uses, and have to go together with it. */
  reexports: z.array(Ref).exactOptional(),
  unresolved: z.array(Ref),
});
export type ReferenceReport = z.infer<typeof ReferenceReport>;

export const Opinion = z.strictObject({
  summary: z.string(),
  objections: z.array(z.string()),
  cap: Confidence.nullable(),
});
export type Opinion = z.infer<typeof Opinion>;

export const Verdict = z
  .strictObject({
    key: Key,
    status: z.enum(["dead", "kept"]),
    confidence: Confidence.nullable(),
    reasons: z.array(z.string()),
  })
  .refine(({ status, confidence }) => (status === "dead") === (confidence !== null), {
    path: ["confidence"],
    error: "a dead verdict needs a confidence and a kept verdict must have null",
  });
export type Verdict = z.infer<typeof Verdict>;

export const CheckResult = z.strictObject({
  name: z.enum(["install", "types", "lint", "tests", "build"]),
  status: z.enum(["pass", "fail", "not-available"]),
  tests: Count.exactOptional(),
  ms: z.number().nonnegative(),
  tail: z.string(),
});
export type CheckResult = z.infer<typeof CheckResult>;

export const ValidationReport = z.strictObject({
  ok: z.boolean(),
  baseline: z.array(CheckResult),
  after: z.array(CheckResult),
});
export type ValidationReport = z.infer<typeof ValidationReport>;

export const Patch = z.strictObject({
  unitKey: Key,
  branch: z.string(),
  baseCommit: Commit,
  commit: Commit,
  files: z.array(z.string()),
  diff: z.string(),
  added: Count,
  removed: Count,
  tirionSession: z.string(),
  vortex: z.enum(["clean", "issues", "not-available"]),
});
export type Patch = z.infer<typeof Patch>;

export const AuditDecision = z.strictObject({ approved: z.boolean(), reasons: z.array(z.string()) });
export type AuditDecision = z.infer<typeof AuditDecision>;

export const GateStatus = z.enum(["passed", "failed", "pending", "not-analysed"]);
export type GateStatus = z.infer<typeof GateStatus>;

export const ActivityEvent = z.strictObject({
  id: z.string(),
  ts: Timestamp,
  shiftId: ShiftId,
  repo: z.string().exactOptional(),
  agent: Agent,
  kind: z.string(),
  message: z.string(),
  ref: z.string().exactOptional(),
  threadId: z.string().exactOptional(),
});
export type ActivityEvent = z.infer<typeof ActivityEvent>;
