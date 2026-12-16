import { type Candidate, Opinion, ReferenceReport, Verdict } from "@dcd/contracts";
import type { Unit } from "@dcd/integrations";
import { z } from "zod";
import type { Deps } from "../deps.ts";
import type { StepContext } from "./steps.ts";

/** Why one finding of a unit is dead. */
export const Evidence = z.strictObject({
  report: ReferenceReport,
  opinion: Opinion.nullable(),
  verdict: Verdict,
});
export type Evidence = z.infer<typeof Evidence>;

type Attempt = StepContext<unknown, unknown>["attempt"];

/** Traces and scores a finding at a commit, with an opinion that was given before. */
export async function traceAgain(
  d: Deps,
  attempt: Attempt,
  at: { repo: string; commit: string; hasTests: boolean },
  finding: Candidate,
  opinion: Opinion | null,
): Promise<Evidence> {
  const report = await attempt(() => d.references(at.repo, at.commit, finding));
  return { report, opinion, verdict: d.score(report, finding, opinion, { hasTests: at.hasTests }) };
}

/** The evidence that `investigate` stored. A newer survey may have replaced it; then it is traced again. */
export async function storedEvidence(d: Deps, attempt: Attempt, { repo, commit, findings }: Unit): Promise<Evidence[]> {
  const hasTests = d.save.survey(repo, commit)?.hasTests ?? false;
  const evidence: Evidence[] = [];
  for (const finding of findings) {
    const row = d.save.finding(repo, finding.key);
    if (row?.commit === commit && row.report && row.status !== "candidate") {
      const { key, status, confidence, reasons, report, opinion = null } = row;
      evidence.push({ report, opinion, verdict: { key, status, confidence, reasons } });
    } else {
      evidence.push(await traceAgain(d, attempt, { repo, commit, hasTests }, finding, null));
    }
  }
  return evidence;
}
