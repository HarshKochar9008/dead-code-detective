import { Candidate, Commit, Confidence } from "@dcd/contracts";
import type { JsonObject } from "@future-agi/omega-core";
import { z } from "zod";
import type { JobState } from "./jobs.ts";
import { type JobKind, threadId } from "./workflows/steps.ts";

/** One job that the crew can run now or later. */
export interface Work {
  kind: JobKind;
  threadId: string;
  repo: string;
  commit: string;
  /** The finding or the unit. A survey has none. */
  key?: string;
  confidence?: Confidence;
  input: JsonObject;
  state: JobState;
  /** The step it waits in, or that runs next. */
  nextStep: string;
  /** What the job is about, for people. */
  subject: string;
  /** The names of the flagged code. */
  symbols: string[];
}

const SHORT_COMMIT = 7;

export const shortCommit = (commit: string): string => commit.slice(0, SHORT_COMMIT);

/** The parts of the three workflows' inputs that the crew itself looks at. */
const JobInput = z.object({
  repo: z.string(),
  commit: Commit,
  candidate: Candidate.optional(),
  key: z.string().optional(),
  path: z.string().optional(),
  confidence: Confidence.optional(),
  findings: z.array(Candidate).default([]),
});

function subjectOf({ candidate, path, confidence, commit }: z.infer<typeof JobInput>): string {
  if (candidate) return `${candidate.symbol} in ${candidate.path}`;
  return path === undefined ? `commit ${shortCommit(commit)}` : `${path} (${confidence} confidence)`;
}

export function toWork(kind: JobKind, rawInput: unknown, state: JobState, nextStep: string): Work {
  const input = JobInput.parse(rawInput);
  const { repo, commit, candidate, confidence, findings } = input;
  const key = candidate?.key ?? input.key;
  return {
    kind,
    threadId: threadId(kind, repo, commit, key),
    repo,
    commit,
    ...(key !== undefined && { key }),
    ...(confidence && { confidence }),
    input: z.record(z.string(), z.json()).parse(rawInput),
    state,
    nextStep,
    subject: subjectOf(input),
    symbols: (candidate ? [candidate] : findings).map(({ symbol }) => symbol),
  };
}

/** The candidate inside a row that has more fields. */
export function candidateOf(row: Candidate): Candidate {
  return z.object(Candidate.shape).parse(row);
}
