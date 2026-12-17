import { z } from "zod";
import { Decision, Outcome } from "./rows.ts";
import { Commit, Confidence, GateStatus, Key, ShiftId, Timestamp } from "./schemas.ts";

const Count = z.int().nonnegative();
const Ms = z.number().nonnegative();

/** One cleanup unit, as every section of the report names it. */
const UnitName = z.strictObject({
  unitKey: Key,
  repo: z.string(),
  path: z.string(),
  symbols: z.array(z.string()),
});

/** A change that a person has to approve or reject. */
export const OpenDecision = UnitName.extend({
  confidence: Confidence,
  findingKeys: z.array(Key),
  reasons: z.array(z.string()),
  /** What was already tried. Null while there is no patch, because low confidence needs the approval first. */
  patch: z.strictObject({ added: Count, removed: Count, checksOk: z.boolean().nullable() }).nullable(),
});
export type OpenDecision = z.infer<typeof OpenDecision>;

export const ReportedPr = UnitName.extend({
  number: z.int().positive(),
  url: z.url(),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  gate: GateStatus,
});
export type ReportedPr = z.infer<typeof ReportedPr>;

export const Interruption = z.strictObject({
  cause: z.enum(["killed", "stopped", "slept"]),
  from: Timestamp,
  to: Timestamp,
  ms: Ms,
  /** The step that ran next. Null if there was nothing to go on with. */
  resumedAt: z.strictObject({ step: z.string(), repo: z.string().nullable() }).nullable(),
});
export type Interruption = z.infer<typeof Interruption>;

const Use = z.strictObject({ used: Count, cap: Count });

export const Night = z.strictObject({
  startedAt: Timestamp,
  endsAt: Timestamp,
  endedAt: Timestamp.nullable(),
  /** The figures below cover the time from `startedAt` until here. */
  until: Timestamp,
  runningMs: Ms,
  /** Inside steps. */
  busyMs: Ms,
  idleMs: Ms,
  downMs: Ms,
  longestStretchMs: Ms,
  interruptions: z.array(Interruption),
  patches: z.strictObject({ tested: Count, passed: Count, failed: Count }),
  use: z.strictObject({ model: Use, tirion: Use }),
  failedLooks: Count,
});
export type Night = z.infer<typeof Night>;

export const KeptFinding = z.strictObject({
  key: Key,
  repo: z.string(),
  path: z.string(),
  symbol: z.string(),
  by: z.enum(["evidence", "person"]),
  reasons: z.array(z.string()),
});
export type KeptFinding = z.infer<typeof KeptFinding>;

export const Failure = z.strictObject({
  problem: z.enum([...Outcome.exclude(["pr-opened", "kept", "rejected"]).options, "report-only"]),
  repo: z.string(),
  /** Null when it is about the whole repository. */
  path: z.string().nullable(),
  symbols: z.array(z.string()),
  reason: z.string(),
});
export type Failure = z.infer<typeof Failure>;

export const Waiting = z.strictObject({
  units: z.array(UnitName.extend({ decision: Decision.nullable(), reason: z.string() })),
  /** Repositories that have as many open pull requests as the crew may open. */
  fullRepos: z.array(z.strictObject({ repo: z.string(), open: Count, cap: Count })),
  /** What this shift has used up. */
  budget: z.array(z.enum(["model", "tirion"])),
  /** Findings without a verdict, or without a unit yet. */
  findings: Count,
  /** Repositories of this shift that were never surveyed. */
  repos: z.array(z.string()),
});
export type Waiting = z.infer<typeof Waiting>;

/** What one shift did and left to do. Every number is a count of stored rows or events. */
export const Report = z.strictObject({
  shiftId: ShiftId,
  /** A run with fakes, in which nothing is real. */
  fake: z.boolean(),
  generatedAt: Timestamp,
  repos: z.array(z.strictObject({ repo: z.string(), commits: z.array(Commit) })),
  counts: z.strictObject({
    /** Findings of this shift. */
    found: Count,
    kept: Count,
    dead: Count,
    /** Investigated in this shift, but looked at again since, so that they are no longer counted here. */
    replaced: Count,
    readyPrs: Count,
  }),
  decisions: z.array(OpenDecision),
  pullRequests: z.array(ReportedPr),
  night: Night,
  kept: z.array(KeptFinding),
  failures: z.array(Failure),
  waiting: Waiting,
});
export type Report = z.infer<typeof Report>;
