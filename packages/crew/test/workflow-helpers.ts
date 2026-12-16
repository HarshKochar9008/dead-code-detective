import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Candidate,
  type CheckResult,
  type Confidence,
  type FindingRow,
  type SurveyRow,
  findingKey,
  unitKey,
} from "@dcd/contracts";
import { type FakeWorld, Fakes, type Unit } from "@dcd/integrations";
import { type Store, openStore } from "@dcd/store";
import { type JsonObject, type OmegaWorkflow, agent, createOmega } from "@future-agi/omega-core";
import { type ScriptedModel, type ScriptedTurn, scriptedModel } from "@future-agi/omega-core/testing";
import { type Deps, type JobState, type Jobs, openJobs } from "../src/index.ts";

export const repo = "owner/a";
export const commit = "a".repeat(40);
export const later = "b".repeat(40);
export const time = "2026-12-17T18:30:00.000Z";

export function check(name: CheckResult["name"], status: CheckResult["status"], tests?: number): CheckResult {
  return { name, status, ms: 5, tail: "", ...(tests === undefined ? {} : { tests }) };
}

export function candidate(symbol: string): Candidate {
  const path = "src/a.ts";
  const key = findingKey("unused-export", path, symbol);
  return { key, type: "unused-export", path, symbol, line: 3, detail: `${symbol} is never imported` };
}

export function makeUnit(confidence: Confidence, findings = [candidate("foo")]): Unit {
  const key = unitKey({ repo, commit }, "src/a.ts", confidence);
  return { key, repo, commit, path: "src/a.ts", confidence, findings };
}

export function survey(extra: Partial<SurveyRow> = {}): SurveyRow {
  const baseline = [check("tests", "pass", 3)];
  return { repo, commit, baseline, reportOnly: false, hasTests: true, candidates: 1, finishedAt: time, ...extra };
}

export const opinion = { summary: "nothing calls it", objections: [], cap: null };
export const approval = { approved: true, reasons: ["removes only the dead export"] };

export function finding(of: Candidate, extra: Partial<FindingRow> = {}): FindingRow {
  return {
    ...of,
    repo,
    commit,
    codeHash: "hash1",
    status: "candidate",
    confidence: null,
    reasons: [],
    updatedAt: time,
    ...extra,
  };
}

/** The findings of a unit as `investigate` leaves them. */
export function investigated({ findings, confidence }: Unit): FindingRow[] {
  return findings.map((of) =>
    finding(of, {
      status: "dead",
      confidence,
      reasons: ["no references"],
      opinion,
      report: {
        key: of.key,
        compilerRefs: [],
        textMatches: [{ path: "docs/old.md", line: 7, text: `see ${of.symbol}` }],
        testOnly: false,
        dynamicReach: false,
        entryPoint: false,
        unresolved: [],
      },
    }),
  );
}

export interface Crew {
  store: Store;
  jobs: Jobs;
  fakes: Fakes;
  investigator: ScriptedModel;
  auditor: ScriptedModel;
  deps: Deps;
  /** Runs the job with this workflow, or goes on with it. Once finished, checks that it ended with `record`. */
  run(workflow: OmegaWorkflow, input: JsonObject, wake?: boolean): Promise<JobState>;
  /** The names of the steps started so far, without their workflow. */
  steps(): string[];
  close(): void;
}

export interface CrewOptions {
  world?: Partial<FakeWorld>;
  opinions?: ScriptedTurn[];
  audits?: ScriptedTurn[];
}

const repeated = (answer: unknown): ScriptedTurn[] => Array.from({ length: 4 }, () => JSON.stringify(answer));

export async function openCrew({ world, opinions, audits }: CrewOptions = {}): Promise<Crew> {
  const dir = mkdtempSync(join(tmpdir(), "dcd-workflows-"));
  const store = openStore(dir);
  const jobs = await openJobs(dir);
  const candidates = [candidate("foo")];
  const fakes = new Fakes({ dir: join(dir, "fakes"), store, world: { candidates, main: commit, ...world } });

  const investigator = scriptedModel({ id: "model-i", turns: opinions ?? repeated(opinion) });
  const auditor = scriptedModel({ id: "model-a", turns: audits ?? repeated(approval) });
  const makeAgent = (name: string, model: string) => agent({ name, model, instructions: "Answer in JSON.", tools: [] });
  const deps: Deps = Object.assign(fakes, {
    agents: { investigator: makeAgent("investigator", "model-i"), auditor: makeAgent("auditor", "model-a") },
    providers: [investigator, auditor],
  });

  const steps = () => fakes.calls().flatMap(({ name }) => (name.includes(".") ? [name.split(".")[1] ?? ""] : []));

  async function run(workflow: OmegaWorkflow, input: JsonObject, wake = false): Promise<JobState> {
    const state = await jobs.run({ threadId: "job", workflow, input, app: createOmega(), wake });
    const last = steps().slice(steps().indexOf("record"));
    if (state === "finished" && last.some((name) => name !== "record")) {
      throw new Error(`Expected no step after record: ${steps().join(", ")}`);
    }
    return state;
  }

  return {
    store,
    jobs,
    fakes,
    investigator,
    auditor,
    deps,
    run,
    steps,
    close() {
      jobs.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
