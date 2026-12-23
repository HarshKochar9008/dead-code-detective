import { z } from "zod";
import { Command, Decision, FindingRow, PrRow, Shift, SurveyRow, UnitRow } from "./rows.ts";
import { ActivityEvent, Agent, Commit, Confidence, FindingType, Timestamp } from "./schemas.ts";

const Count = z.int().nonnegative();

/** The longest shift that can be asked for through the API, in hours. */
export const MAX_REQUESTED_HOURS = 12;

const PageQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});

export const FindingsQuery = PageQuery.extend({
  repo: z.string().exactOptional(),
  type: FindingType.exactOptional(),
  confidence: Confidence.exactOptional(),
  status: FindingRow.shape.status.exactOptional(),
  /** Only findings whose change waits for a person. */
  needsDecision: z.literal("true").exactOptional(),
});
export type FindingsQuery = z.infer<typeof FindingsQuery>;

export const FindingQuery = z.strictObject({ repo: z.string().exactOptional() });

export const EventsQuery = z.strictObject({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const StreamQuery = EventsQuery.pick({ after: true });

/** One sentence of the report's voice script, counted from 0. */
export const VoiceQuery = z.strictObject({ line: z.coerce.number().int().nonnegative() });

const HOURS = `must be a number above 0 and at most ${MAX_REQUESTED_HOURS}`;

export const StartRequest = z.strictObject({
  repos: z.array(z.string()).min(1, "must name at least one repository"),
  hours: z.number(HOURS).positive(HOURS).max(MAX_REQUESTED_HOURS, HOURS),
});
export type StartRequest = z.infer<typeof StartRequest>;

export const StopRequest = z.strictObject({});

export const DecisionRequest = z.strictObject({ decision: Decision });

/** The answer to a command or a decision that was stored. */
export const Accepted = z.strictObject({ message: z.string() });

export const ApiError = z.strictObject({
  error: z.string(),
  /** The decision that counts, if this one came second. */
  current: Decision.exactOptional(),
  /** The findings that a key without a repository could mean. */
  candidates: z.array(FindingRow.pick({ repo: true, path: true, symbol: true })).exactOptional(),
});
export type ApiError = z.infer<typeof ApiError>;

const Use = z.strictObject({ used: Count, cap: Count });

export const Status = z.strictObject({
  crew: z.enum(["up", "down", "never-started"]),
  lastHeartbeat: Timestamp.nullable(),
  /** A run with fakes, in which nothing is real. */
  fake: z.boolean(),
  /** The shift that is under way, also while the crew is down. */
  shift: Shift.nullable(),
  latestShift: Shift.nullable(),
  /** The step that runs at this moment. */
  step: z
    .strictObject({
      name: z.string(),
      agent: Agent,
      repo: z.string().nullable(),
      ref: z.string().nullable(),
      message: z.string(),
      startedAt: Timestamp,
    })
    .nullable(),
  /** What the crew was asked to do and has not taken up yet. */
  waitingCommands: z.array(Command.shape.kind),
  /** Over every repository and shift. */
  counts: z.strictObject({
    findings: Count,
    investigated: Count,
    dead: Count,
    kept: Count,
    needDecision: Count,
    openPrs: Count,
    readyPrs: Count,
  }),
  /** Of the newest shift. */
  use: z.strictObject({ model: Use, tirion: Use }),
  /** The number of the newest event, from which a client can go back or on. */
  lastEvent: Count,
});
export type Status = z.infer<typeof Status>;

export const RepoStatus = z.strictObject({
  repo: z.string(),
  /** Null for the repository's default branch. */
  branch: z.string().nullable(),
  sonarProject: z.string().nullable(),
  /** Why the crew may not work on it for now, as repos.json says. */
  hold: z.string().nullable().default(null),
  head: z.strictObject({ commit: Commit, checkedAt: Timestamp }).nullable(),
  survey: SurveyRow.nullable(),
  openPrs: Count,
});
export type RepoStatus = z.infer<typeof RepoStatus>;

export const RepoList = z.strictObject({ items: z.array(RepoStatus) });

const Decided = z.strictObject({ decision: Decision, decidedAt: Timestamp });

/** What became of a finding's clean-up unit. */
const UnitParts = z.strictObject({
  unit: UnitRow.nullable(),
  decision: Decided.nullable(),
  needsDecision: z.boolean(),
  pr: PrRow.nullable(),
});

/** A finding in a list: everything but its evidence. */
export const FindingSummary = z.strictObject({
  ...FindingRow.omit({ report: true, opinion: true, codeHash: true }).shape,
  unit: z
    .strictObject({
      state: UnitRow.shape.state,
      outcome: UnitRow.shape.outcome.unwrap().nullable(),
      decision: Decision.nullable(),
      needsDecision: z.boolean(),
      pr: PrRow.pick({ number: true, url: true, state: true, draft: true, gate: true }).nullable(),
    })
    .nullable(),
});
export type FindingSummary = z.infer<typeof FindingSummary>;

export const FindingPage = z.strictObject({
  items: z.array(FindingSummary),
  total: Count,
  limit: Count,
  offset: Count,
});
export type FindingPage = z.infer<typeof FindingPage>;

/** Evidence, opinion and reasons are in the finding; diff, checks and audit in the unit. */
export const FindingDetail = UnitParts.extend({ finding: FindingRow, history: z.array(ActivityEvent) });
export type FindingDetail = z.infer<typeof FindingDetail>;

export const UnitDetail = UnitParts.extend({
  unit: UnitRow,
  findings: z.array(FindingRow),
  history: z.array(ActivityEvent),
});
export type UnitDetail = z.infer<typeof UnitDetail>;

export const EventPage = z.strictObject({
  items: z.array(z.strictObject({ seq: Count, event: ActivityEvent })),
  /** Give it as `after` to get the next page. */
  next: Count,
  last: Count,
});
export type EventPage = z.infer<typeof EventPage>;

/** What the setup check found, one line for each thing it looked at. It only reads; nothing is started. */
export const SetupCheck = z.strictObject({
  items: z.array(z.strictObject({ ok: z.boolean(), text: z.string() })),
  checkedAt: Timestamp,
});
export type SetupCheck = z.infer<typeof SetupCheck>;

/** Whether the voice note and the Discord post are set up. A webhook or a key is never sent. */
export const Integrations = z.strictObject({
  voice: z.strictObject({ on: z.boolean(), service: z.string().nullable(), problem: z.string().nullable() }),
  /** channel: where the webhook posts, to open in Discord; channelProblem: why that is not known. */
  discord: z.strictObject({
    on: z.boolean(),
    problem: z.string().nullable(),
    channel: z.string().nullable(),
    channelProblem: z.string().nullable(),
  }),
});
export type Integrations = z.infer<typeof Integrations>;
