import {
  AuditDecision,
  Commit,
  type Confidence,
  GateStatus,
  Patch,
  PrRow,
  type UnitRow,
  ValidationReport,
} from "@dcd/contracts";
import { RefusedError, Unit } from "@dcd/integrations";
import type { OmegaWorkflow } from "@future-agi/omega-core";
import { z } from "zod";
import type { Deps } from "../deps.ts";
import { ask, parseAnswer, promptWith } from "./ask.ts";
import { changedLines } from "./diff.ts";
import { Evidence, storedEvidence, traceAgain } from "./evidence.ts";
import { prBody } from "./pr-body.ts";
import { type Ending, type StepContext, type StepResult, defineJob, need } from "./steps.ts";

const GATE_POLL_MS = 30_000;
const GATE_WAIT_MS = 20 * 60_000;
const LEVELS: readonly Confidence[] = ["low", "medium", "high"];

const State = z.strictObject({
  evidence: z.array(Evidence).exactOptional(),
  patch: Patch.exactOptional(),
  validation: ValidationReport.exactOptional(),
  auditAnswer: z.string().exactOptional(),
  audit: AuditDecision.exactOptional(),
  /** The new head of main, if it is no longer the unit's commit. */
  movedTo: Commit.exactOptional(),
  pr: PrRow.pick({ number: true, url: true, state: true }).exactOptional(),
  gate: GateStatus.exactOptional(),
});
type State = z.infer<typeof State>;

type Context = StepContext<Unit, State>;
type CleanupStep = (d: Deps, context: Context) => StepResult<State> | Promise<StepResult<State>>;

const AUDIT_TASK = [
  "An automated tool removed code that the evidence below says is dead. Review the change.",
  "Approve only if it removes nothing beyond what the evidence covers, plus imports and tests left unused by that.",
  "Refuse if you are unsure.",
  'Answer with one JSON object and nothing else: {"approved": boolean, "reasons": string[]}.',
].join("\n");

const GATE_REASONS: Record<GateStatus, string> = {
  passed: "SonarQube passed; ready for review",
  failed: "SonarQube failed; the pull request stays a draft",
  "not-analysed": "SonarQube did not analyse it; the pull request stays a draft",
  pending: "SonarQube gave no result in time; the pull request stays a draft",
};

const kept = (reason: string): { ending: Ending } => ({ ending: { outcome: "kept", reason } });

const REPORT_ONLY = "The repository is report-only, because a check already fails without any change";

/** What must hold before any other work on the unit, whichever step comes first. */
function refusal({ save }: Deps, { input: unit }: Context, confidence: Confidence): { ending: Ending } | undefined {
  if (unit.confidence !== confidence) {
    const reason = `A ${unit.confidence} unit was given to the workflow for ${confidence} units`;
    return { ending: { outcome: "error", reason } };
  }
  const survey = save.survey(unit.repo, unit.commit);
  if (!survey) return kept("The repository was not surveyed at this commit");
  return survey.reportOnly ? kept(REPORT_ONLY) : undefined;
}

async function makePatch(d: Deps, { input, attempt }: Context, commit: string): Promise<Patch> {
  const patch = await attempt(() => {
    d.onUse?.("tirion");
    return d.patch({ ...input, commit });
  });
  if (patch.vortex === "issues") throw new RefusedError("Tirion's SonarQube check found issues in the change");
  return patch;
}

async function checkPatch(d: Deps, { input, attempt }: Context, patch: Patch): Promise<StepResult<State>> {
  const validation = await attempt(() => d.validate(input.repo, patch));
  if (validation.ok) return { validation };
  const failed = validation.after.filter(({ status }) => status === "fail").map(({ name }) => name);
  const reason = `The checks are worse than before the change. Failing now: ${failed.join(", ") || "none"}`;
  return { validation, ending: { outcome: "validation-failed", reason } };
}

/** Says which finding no longer counts as dead with at least the confidence its unit was made with, and why. */
function weakness({ findings, confidence }: Unit, evidence: Evidence[]): string | undefined {
  for (const { verdict } of evidence) {
    const name = findings.find(({ key }) => key === verdict.key)?.symbol ?? verdict.key;
    if (verdict.confidence === null) return `${name} is not dead: ${verdict.reasons.join("; ")}`;
    const isLower = LEVELS.indexOf(verdict.confidence) < LEVELS.indexOf(confidence);
    if (isLower) return `${name} has only ${verdict.confidence} confidence`;
  }
  return undefined;
}

const patch: CleanupStep = async (d, context) => {
  const evidence = await storedEvidence(d, context.attempt, context.input);
  const weak = weakness(context.input, evidence);
  if (weak) return kept(weak);
  return { evidence, patch: await makePatch(d, context, context.input.commit) };
};

const validate: CleanupStep = (d, context) => checkPatch(d, context, need(context.state, "patch"));

const audit: CleanupStep = async (d, { input, state, attempt }) => {
  const { commit, diff } = need(state, "patch");
  const prompt = promptWith(AUDIT_TASK, {
    Findings: input.findings,
    Evidence: state.evidence,
    Checks: state.validation,
    Diff: diff,
  });
  // The patched commit, so that a use that is left can be found. What was removed is in the diff.
  return { auditAnswer: await attempt(() => ask(d, "auditor", prompt, { repo: input.repo, commit })) };
};

const checkAudit: CleanupStep = (_d, { state }) => {
  const invalid = { approved: false, reasons: ["The auditor's answer was not valid"] };
  const decision = parseAnswer(AuditDecision, need(state, "auditAnswer")) ?? invalid;
  if (decision.approved) return { audit: decision };
  const reason = decision.reasons.join("; ") || "The auditor gave no reason";
  return { audit: decision, ending: { outcome: "audit-refused", reason } };
};

const awaitApproval: CleanupStep = (d, { input, park }) => {
  let decision = d.decision(input.key);
  while (decision === undefined) {
    park("approval", "Waiting for a person to approve or reject");
    decision = d.decision(input.key);
  }
  return decision === "approved" ? {} : { ending: { outcome: "rejected", reason: "A person rejected this change" } };
};

/** Traces every finding again at the new head of main, and gives the new evidence or why the code is kept. */
async function recheck(
  d: Deps,
  { input: unit, state, attempt }: Context,
  head: string,
): Promise<{ evidence: Evidence[] } | { ending: Ending }> {
  const { repo, findings } = unit;
  const survey = d.save.survey(repo, head) ?? d.save.survey(repo, unit.commit);
  if (survey?.reportOnly) return kept(REPORT_ONLY);
  const at = { repo, commit: head, hasTests: survey?.hasTests ?? false };
  const evidence: Evidence[] = [];
  for (const finding of findings) {
    const earlier = state.evidence?.find(({ verdict }) => verdict.key === finding.key);
    evidence.push(await traceAgain(d, attempt, at, finding, earlier?.opinion ?? null));
  }
  const weak = weakness(unit, evidence);
  return weak ? kept(`Main moved, and ${weak}`) : { evidence };
}

const freshness: CleanupStep = async (d, context) => {
  const { input: unit, attempt } = context;
  const head = await attempt(() => d.headOfMain(unit.repo));
  if (head === unit.commit) return {};
  const checked = await recheck(d, context, head);
  return "ending" in checked ? checked : { ...checked, movedTo: head };
};

const repatch: CleanupStep = async (d, context) => {
  const { movedTo } = context.state;
  if (movedTo === undefined) return {};
  const reviewed = need(context.state, "patch");
  const next = await makePatch(d, context, movedTo);
  if (changedLines(next.diff) === changedLines(reviewed.diff)) return { patch: next };
  return kept("Main moved, and the change is no longer the one that was reviewed");
};

const revalidate: CleanupStep = (d, context) =>
  context.state.movedTo === undefined ? {} : checkPatch(d, context, need(context.state, "patch"));

function savePr(
  d: Deps,
  { input, state }: Context,
  pr: Pick<PrRow, "number" | "url" | "state" | "draft" | "gate">,
): void {
  const { branch } = need(state, "patch");
  d.save.upsertPr({ ...pr, repo: input.repo, unitKey: input.key, branch, updatedAt: d.now().toISOString() });
}

/** The unit may have waited since its freshness check, so main is looked at once more. */
async function staleness(d: Deps, context: Context): Promise<Ending | undefined> {
  const { input: unit, state, attempt } = context;
  const head = await attempt(() => d.headOfMain(unit.repo));
  if (head === (state.movedTo ?? unit.commit)) return undefined;
  const checked = await recheck(d, context, head);
  return "ending" in checked ? checked.ending : undefined;
}

const openPr: CleanupStep = async (d, context) => {
  const { input: unit, state, attempt } = context;
  const reviewed = need(state, "patch");
  // One that is there already was opened by this step before it was interrupted, so it is adopted wherever main is now.
  const earlier = await attempt(() => d.findPr(unit.repo, reviewed.branch));
  const ending = earlier ? undefined : await staleness(d, context);
  if (ending) return { ending };
  const body = prBody({
    unit,
    evidence: need(state, "evidence"),
    patch: reviewed,
    validation: need(state, "validation"),
    audit: need(state, "audit"),
  });
  const pr = earlier ?? (await attempt(() => d.openPr(unit.repo, reviewed, body)));
  const isOpen = pr.state === "open";
  savePr(d, context, { ...pr, draft: true, gate: isOpen ? "pending" : "not-analysed" });
  if (isOpen) return { pr };
  return { pr, ending: { outcome: "pr-opened", reason: `Pull request #${pr.number} is already ${pr.state}` } };
};

async function awaitGate(d: Deps, { input: { repo }, attempt, park }: Context, number: number): Promise<GateStatus> {
  for (let waited = 0; ; waited += GATE_POLL_MS) {
    const gate = await attempt(() => d.gate(repo, number));
    if (gate !== "pending") return gate;
    if (waited >= GATE_WAIT_MS || d.isStopping?.()) break;
    await d.delay(GATE_POLL_MS);
  }
  park("blocked", `SonarQube has no result for pull request #${number} yet`);
  return "pending";
}

const confirmGate: CleanupStep = async (d, context) => {
  const { input, state, attempt } = context;
  const pr = need(state, "pr");
  const gate = await awaitGate(d, context, pr.number);
  const passed = gate === "passed";
  if (passed) await attempt(() => d.markReady(input.repo, pr.number));
  savePr(d, context, { ...pr, draft: !passed, gate });
  return { gate };
};

async function suppress(d: Deps, { input: { repo, commit, findings }, state, attempt }: Context): Promise<void> {
  const at = state.patch?.baseCommit ?? commit;
  for (const finding of findings) {
    d.save.suppress(repo, finding.key, await attempt(() => d.codeHash(repo, at, finding)));
  }
}

function saveUnit(
  d: Deps,
  { input, state, ending }: Pick<Context, "input" | "state" | "ending">,
  status: UnitRow["state"],
  reason = ending?.reason,
): void {
  const { findings, ...unit } = input;
  const { patch, validation, audit } = state;
  d.save.upsertUnit({
    ...unit,
    findingKeys: findings.map(({ key }) => key),
    state: status,
    ...(ending && { outcome: ending.outcome }),
    ...(reason !== undefined && { reason }),
    ...(patch && { patch }),
    ...(validation && { validation }),
    ...(audit && { audit }),
    updatedAt: d.now().toISOString(),
  });
}

async function record(d: Deps, context: Context): Promise<Ending> {
  const { state } = context;
  const ending = context.ending ?? { outcome: "pr-opened", reason: GATE_REASONS[need(state, "gate")] };
  // Saved first, so that the result stands even if suppressing the findings parks the job.
  saveUnit(d, { ...context, ending }, "done");
  if (ending.outcome === "rejected" || state.pr?.state === "closed") await suppress(d, context);
  return ending;
}

const STEPS = {
  patch,
  validate,
  audit,
  check_audit: checkAudit,
  await_approval: awaitApproval,
  freshness,
  repatch,
  revalidate,
  open_pr: openPr,
  confirm_gate: confirmGate,
} satisfies Record<string, CleanupStep>;

type StepName = keyof typeof STEPS;

const REVIEW: readonly StepName[] = ["patch", "validate", "audit", "check_audit"];
const FRESH: readonly StepName[] = ["freshness", "repatch", "revalidate"];
const PUBLISH: readonly StepName[] = ["open_pr", "confirm_gate"];

const ORDER: Record<Confidence, readonly StepName[]> = {
  high: [...REVIEW, ...FRESH, ...PUBLISH],
  medium: [...REVIEW, "await_approval", ...FRESH, ...PUBLISH],
  low: ["await_approval", ...REVIEW, ...FRESH, ...PUBLISH],
};

/** Once per unit: removes its code and opens a draft pull request, after approval unless the confidence is high. */
export function cleanupWorkflow(d: Deps, confidence: Confidence): OmegaWorkflow {
  return defineJob(d, {
    kind: "cleanup",
    input: Unit,
    state: State,
    steps: ORDER[confidence].map((name, i) => [
      name,
      (context: Context) => (i === 0 ? refusal(d, context, confidence) : undefined) ?? STEPS[name](d, context),
    ]),
    record: (context) => record(d, context),
    onStatus: ({ status, reason, ...known }) => saveUnit(d, known, status, reason),
  });
}
