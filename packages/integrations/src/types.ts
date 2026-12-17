import {
  Candidate,
  type CheckResult,
  Commit,
  Confidence,
  type GateStatus,
  Key,
  type Opinion,
  type Patch,
  type PrRow,
  type ReferenceReport,
  type ValidationReport,
  type Verdict,
} from "@dcd/contracts";
import type { Decision, Store } from "@dcd/store";
import { z } from "zod";

/** One pull request's worth of work: the findings of one confidence level in one file. */
export const Unit = z.strictObject({
  key: Key,
  repo: z.string(),
  commit: Commit,
  path: z.string(),
  confidence: Confidence,
  findings: z.array(Candidate),
});
export type Unit = z.infer<typeof Unit>;

/** The network, a rate limit or a timeout: the same call may succeed later. */
export class InfraError extends Error {
  override name = "InfraError";
}

/** The change itself is not acceptable, for example because it touches other files. Trying again does not help. */
export class RefusedError extends Error {
  override name = "RefusedError";
}

export interface PullRequest {
  number: number;
  url: string;
  state: PrRow["state"];
}

/** Everything the workflows need from outside, except the agents. Each function must be safe to repeat. */
export interface Integrations {
  scan(repo: string, commit: string): Promise<Candidate[]>;
  references(repo: string, commit: string, candidate: Candidate): Promise<ReferenceReport>;
  score(
    report: ReferenceReport,
    candidate: Candidate,
    opinion: Opinion | null,
    context: { hasTests: boolean },
  ): Verdict;
  /** Identifies the flagged code itself, so that a suppressed finding comes back once that code changes. */
  codeHash(repo: string, commit: string, candidate: Candidate): Promise<string>;
  baseline(repo: string, commit: string): Promise<CheckResult[]>;
  patch(unit: Unit): Promise<Patch>;
  validate(repo: string, patch: Patch): Promise<ValidationReport>;
  /** The pull request that this branch has, also one that was closed or merged. */
  findPr(repo: string, branch: string): Promise<PullRequest | undefined>;
  /** Opens a draft, or gives the pull request that the patch's branch already has. */
  openPr(repo: string, patch: Patch, body: string): Promise<PullRequest>;
  /** What became of a pull request, which a person may have closed or merged. */
  pullRequest(repo: string, number: number): Promise<PullRequest>;
  gate(repo: string, number: number): Promise<GateStatus>;
  markReady(repo: string, number: number): Promise<void>;
  headOfMain(repo: string): Promise<string>;
  decision(unitKey: string): Decision | undefined;
  now(): Date;
  /** Waits this long, or until the signal aborts. Being cut short is not an error. */
  delay(ms: number, signal?: AbortSignal): Promise<void>;
  /** Called when there is nothing left to do. Removes what was kept only to make later calls faster. */
  tidy?(): Promise<void>;
  /** Called inside each step before it does anything. */
  onStep?(workflow: string, step: string): Promise<void>;
  save: Store;
}
