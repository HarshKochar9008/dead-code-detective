import { Candidate, CheckResult, Commit } from "@dcd/contracts";
import type { OmegaWorkflow } from "@future-agi/omega-core";
import { z } from "zod";
import type { Deps } from "../deps.ts";
import { type StepContext, defineJob, need } from "./steps.ts";

const Input = z.strictObject({ repo: z.string(), commit: Commit });

const State = z.strictObject({
  baseline: z.array(CheckResult).exactOptional(),
  candidates: z.array(z.strictObject({ candidate: Candidate, codeHash: z.string() })).exactOptional(),
});

type Context = StepContext<z.infer<typeof Input>, z.infer<typeof State>>;

async function scan(d: Deps, { input: { repo, commit }, attempt }: Context) {
  const candidates = [];
  for (const candidate of await attempt(() => d.scan(repo, commit))) {
    candidates.push({ candidate, codeHash: await attempt(() => d.codeHash(repo, commit, candidate)) });
  }
  return { candidates };
}

function record(d: Deps, { input: { repo, commit }, state, ending }: Context) {
  // Without a survey row nothing is cleaned up at this commit, which is right for a survey that did not finish.
  if (ending) return ending;
  const baseline = need(state, "baseline");
  const reported = need(state, "candidates").filter(
    ({ candidate, codeHash }) => !d.save.isSuppressed(repo, candidate.key, codeHash),
  );
  const finishedAt = d.now().toISOString();
  for (const { candidate, codeHash } of reported) {
    d.save.upsertFinding({
      ...candidate,
      repo,
      commit,
      codeHash,
      status: "candidate",
      confidence: null,
      reasons: [],
      updatedAt: finishedAt,
    });
  }
  d.save.upsertSurvey({
    repo,
    commit,
    baseline,
    reportOnly: baseline.some(({ status }) => status === "fail"),
    hasTests: baseline.some(({ name, status }) => name === "tests" && status === "pass"),
    candidates: reported.length,
    finishedAt,
  });
  return { outcome: "surveyed" };
}

/** Once per repository and commit: runs its checks as they are, and finds what may be dead. */
export function surveyWorkflow(d: Deps): OmegaWorkflow {
  return defineJob(d, {
    kind: "survey",
    input: Input,
    state: State,
    steps: [
      [
        "baseline",
        async ({ input: { repo, commit }, attempt }) => ({ baseline: await attempt(() => d.baseline(repo, commit)) }),
      ],
      ["scan", (context) => scan(d, context)],
    ],
    record: (context) => record(d, context),
  });
}
