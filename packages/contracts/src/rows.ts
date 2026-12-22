import { z } from "zod";
import {
  AuditDecision,
  Candidate,
  CheckResult,
  Commit,
  Confidence,
  GateStatus,
  Key,
  Opinion,
  Patch,
  ReferenceReport,
  ShiftId,
  Timestamp,
  ValidationReport,
} from "./schemas.ts";

export const FindingRow = z.strictObject({
  ...Candidate.shape,
  repo: z.string(),
  commit: Commit,
  codeHash: z.string(),
  status: z.enum(["candidate", "dead", "kept"]),
  confidence: Confidence.nullable(),
  reasons: z.array(z.string()),
  report: ReferenceReport.exactOptional(),
  opinion: Opinion.exactOptional(),
  unitKey: Key.exactOptional(),
  updatedAt: Timestamp,
});
export type FindingRow = z.infer<typeof FindingRow>;

export const SurveyRow = z.strictObject({
  repo: z.string(),
  commit: Commit,
  baseline: z.array(CheckResult),
  /** A check already fails on the untouched commit, so nothing in the repository is cleaned up. */
  reportOnly: z.boolean(),
  hasTests: z.boolean(),
  candidates: z.int().nonnegative(),
  /**
   * Candidates whose finding was left as it was, because a person was deciding on its change of an older commit.
   * Each is what the survey found at this commit, for when that change is done.
   */
  held: z.array(z.strictObject({ candidate: Candidate, codeHash: z.string() })).exactOptional(),
  finishedAt: Timestamp,
});
export type SurveyRow = z.infer<typeof SurveyRow>;

/** What a person said about a cleanup unit. */
export const Decision = z.enum(["approved", "rejected"]);
export type Decision = z.infer<typeof Decision>;

/** How the work on a cleanup unit ended. */
export const Outcome = z.enum([
  "pr-opened",
  "kept",
  "rejected",
  "validation-failed",
  "audit-refused",
  "patch-refused",
  "blocked",
  "error",
]);
export type Outcome = z.infer<typeof Outcome>;

export const UnitRow = z.strictObject({
  key: Key,
  repo: z.string(),
  commit: Commit,
  path: z.string(),
  confidence: Confidence,
  findingKeys: z.array(Key),
  state: z.enum(["queued", "working", "parked-approval", "parked-blocked", "done"]),
  outcome: Outcome.exactOptional(),
  reason: z.string().exactOptional(),
  patch: Patch.exactOptional(),
  validation: ValidationReport.exactOptional(),
  audit: AuditDecision.exactOptional(),
  updatedAt: Timestamp,
});
export type UnitRow = z.infer<typeof UnitRow>;

export const PrRow = z.strictObject({
  repo: z.string(),
  number: z.int().positive(),
  url: z.url(),
  unitKey: Key,
  branch: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  gate: GateStatus,
  updatedAt: Timestamp,
});
export type PrRow = z.infer<typeof PrRow>;

export const Shift = z.strictObject({
  id: ShiftId,
  repos: z.array(z.string()),
  startedAt: Timestamp,
  endsAt: Timestamp,
  endedAt: Timestamp.nullable(),
});
export type Shift = z.infer<typeof Shift>;

export const Command = z.strictObject({
  id: z.int().positive(),
  kind: z.enum(["start", "stop"]),
  payload: z.record(z.string(), z.json()),
  createdAt: Timestamp,
});
export type Command = z.infer<typeof Command>;
