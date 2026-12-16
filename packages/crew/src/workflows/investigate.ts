import { Candidate, Commit, Opinion, ReferenceReport, Verdict } from "@dcd/contracts";
import type { OmegaWorkflow } from "@future-agi/omega-core";
import { z } from "zod";
import type { Deps } from "../deps.ts";
import { ask, parseAnswer, promptWith } from "./ask.ts";
import { type StepContext, defineJob, need } from "./steps.ts";

const Input = z.strictObject({ repo: z.string(), commit: Commit, candidate: Candidate });

const State = z.strictObject({
  report: ReferenceReport.exactOptional(),
  answer: z.string().exactOptional(),
  opinion: Opinion.nullable().exactOptional(),
  verdict: Verdict.exactOptional(),
});

type Context = StepContext<z.infer<typeof Input>, z.infer<typeof State>>;

const TASK = [
  "A tool flagged the code below as dead. Look for reasons why it may still be in use, and list each as an objection.",
  'Answer with one JSON object and nothing else: {"summary": string, "objections": string[],',
  '"cap": "high" | "medium" | "low" | null}. Use cap to set the highest confidence you accept, or null for no limit.',
].join("\n");

function score(d: Deps, { input: { repo, commit, candidate }, state }: Context) {
  const hasTests = d.save.survey(repo, commit)?.hasTests ?? false;
  return { verdict: d.score(need(state, "report"), candidate, state.opinion ?? null, { hasTests }) };
}

function record(d: Deps, { input: { repo, commit, candidate }, state, ending }: Context) {
  const { report, opinion } = state;
  const result = ending
    ? { status: "candidate" as const, confidence: null, reasons: [`${ending.outcome}: ${ending.reason}`] }
    : need(state, "verdict");
  const row = d.save.finding(repo, candidate.key);
  // A newer survey may have replaced the row while this job was parked. Then its own investigation counts.
  if (row?.commit === commit) {
    const updatedAt = d.now().toISOString();
    d.save.upsertFinding({ ...row, ...result, ...(report && { report }), ...(opinion && { opinion }), updatedAt });
  }
  return { outcome: ending?.outcome ?? result.status, reason: result.reasons.join("; ") };
}

/** Once per candidate: collects the evidence and decides whether the code is dead. */
export function investigateWorkflow(d: Deps): OmegaWorkflow {
  return defineJob(d, {
    kind: "investigate",
    input: Input,
    state: State,
    steps: [
      [
        "references",
        async ({ input: { repo, commit, candidate }, attempt }) => ({
          report: await attempt(() => d.references(repo, commit, candidate)),
        }),
      ],
      [
        "opinion",
        async ({ input: { candidate }, state: { report }, attempt }) => {
          const prompt = promptWith(TASK, { Finding: candidate, References: report });
          return { answer: await attempt(() => ask(d, "investigator", prompt)) };
        },
      ],
      ["check_opinion", ({ state }) => ({ opinion: parseAnswer(Opinion, need(state, "answer")) })],
      ["score", (context) => score(d, context)],
    ],
    record: (context) => record(d, context),
  });
}
