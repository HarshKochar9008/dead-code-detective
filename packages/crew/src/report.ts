import type {
  ActivityEvent,
  Failure,
  FindingRow,
  KeptFinding,
  Night,
  OpenDecision,
  Report,
  ReportedPr,
  Shift,
  SurveyRow,
  UnitRow,
  Waiting,
} from "@dcd/contracts";
import type { Store } from "@dcd/store";
import type { CrewConfig } from "./config.ts";
import { isFakeShift } from "./fake-crew.ts";
import { waitsForBudget } from "./limits.ts";
import { nightTimes } from "./night-times.ts";
import { CHECK_FAILED, JOB_FAILED, JOB_FINISHED, STEP_PARKED, STEP_STARTED } from "./step-log.ts";
import { threadId } from "./workflows/steps.ts";

export interface ReportOptions {
  config: CrewConfig;
  now: Date;
}

/** What belongs to one shift. A finding and a unit do if an event of the shift is about them. */
interface Scope {
  store: Store;
  config: CrewConfig;
  shift: Shift;
  events: ActivityEvent[];
  /** The newest event of each job that says where the job is. */
  jobs: Map<string, ActivityEvent>;
  findings: FindingRow[];
  /** How many investigations of this shift have no row any more, because a later survey replaced it. */
  replaced: number;
  units: UnitRow[];
  /** Every unfinished unit in the shift's repositories, whichever shift began it. */
  openUnits: UnitRow[];
}

const JOB_STATES: readonly string[] = [STEP_STARTED, STEP_PARKED, JOB_FAILED, JOB_FINISHED];
const COMMIT_LENGTH = 40;

const investigationOf = ({ repo, commit, key }: FindingRow): string => threadId("investigate", repo, commit, key);

function scopeOf(store: Store, config: CrewConfig, shift: Shift): Scope {
  const events = store.events(shift.id);
  const jobs = new Map(
    events.flatMap((event) => (event.threadId && JOB_STATES.includes(event.kind) ? [[event.threadId, event] as const] : [])),
  );
  const refs = new Set(events.map(({ ref }) => ref));
  const findings = store.findings().filter((row) => {
    const isSurveyed = jobs.has(threadId("survey", row.repo, row.commit));
    return isSurveyed || jobs.has(investigationOf(row)) || (row.unitKey !== undefined && refs.has(row.unitKey));
  });
  const found = new Set(findings.map(investigationOf));
  const unitKeys = new Set(findings.map(({ unitKey }) => unitKey));
  const units = store.units();
  return {
    store,
    config,
    shift,
    events,
    jobs,
    findings,
    replaced: [...jobs.keys()].filter((thread) => thread.startsWith("investigate:") && !found.has(thread)).length,
    units: units.filter(({ key }) => refs.has(key) || unitKeys.has(key)),
    openUnits: units.filter(({ repo, state }) => shift.repos.includes(repo) && state !== "done"),
  };
}

function rowsOf(store: Store, { repo, findingKeys }: UnitRow): FindingRow[] {
  return findingKeys.flatMap((key) => store.finding(repo, key) ?? []);
}

const symbolsOf = (store: Store, unit: UnitRow): string[] => rowsOf(store, unit).map(({ symbol }) => symbol);

function nameOf(store: Store, unit: UnitRow) {
  return { unitKey: unit.key, repo: unit.repo, path: unit.path, symbols: symbolsOf(store, unit) };
}

const isUndecided = (store: Store, { state, key }: UnitRow): boolean => {
  return state === "parked-approval" && store.decision(key) === undefined;
};

function decisionsOf({ store, openUnits }: Scope): OpenDecision[] {
  return openUnits
    .filter((unit) => isUndecided(store, unit))
    .map((unit) => {
      const { key, confidence, findingKeys, patch, validation } = unit;
      const reasons = rowsOf(store, unit).flatMap((row) => (row.unitKey === key ? row.reasons : []));
      const tried = patch && { added: patch.added, removed: patch.removed, checksOk: validation?.ok ?? null };
      return { ...nameOf(store, unit), confidence, findingKeys, reasons: [...new Set(reasons)], patch: tried ?? null };
    });
}

function pullRequestsOf({ store, units }: Scope): ReportedPr[] {
  const prs = store.prs();
  return units.flatMap((unit) =>
    prs
      .filter(({ unitKey }) => unitKey === unit.key)
      .map(({ number, url, state, draft, gate }) => ({ ...nameOf(store, unit), number, url, state, draft, gate })),
  );
}

/** Open, out of draft and passed by SonarQube. */
export function isReady({ state, draft, gate }: Pick<ReportedPr, "state" | "draft" | "gate">): boolean {
  return state === "open" && !draft && gate === "passed";
}

function nightOf({ store, config, shift, events, units }: Scope): Night {
  const { id, startedAt, endsAt, endedAt } = shift;
  const tested = units.flatMap(({ validation }) => validation ?? []);
  const passed = tested.filter(({ ok }) => ok).length;
  return {
    startedAt,
    endsAt,
    endedAt,
    ...nightTimes(store, shift, events),
    patches: { tested: tested.length, passed, failed: tested.length - passed },
    use: {
      model: { used: store.use(id, "model"), cap: config.maxModelCalls },
      tirion: { used: store.use(id, "tirion"), cap: config.maxTirionRuns },
    },
    failedLooks: events.filter(({ kind }) => kind === CHECK_FAILED).length,
  };
}

/** Kept by its verdict, or because its unit ended without a change although nothing failed. */
function keptOf({ findings, units }: Scope): KeptFinding[] {
  return findings.flatMap((row): KeptFinding[] => {
    const { key, repo, path, symbol, status, unitKey } = row;
    const kept = { key, repo, path, symbol, by: "evidence" as const, reasons: row.reasons };
    if (status === "kept") return [kept];
    const unit = units.find((each) => each.key === unitKey);
    const reasons = [unit?.reason ?? "No reason was stored"];
    if (unit?.outcome === "rejected") return [{ ...kept, by: "person", reasons }];
    return unit?.outcome === "kept" ? [{ ...kept, reasons }] : [];
  });
}

function reportOnly({ repo, baseline }: SurveyRow): Failure {
  const failing = baseline.filter(({ status }) => status === "fail").map(({ name }) => name);
  const reason = `These checks already fail without any change: ${failing.join(", ")}`;
  return { problem: "report-only", repo, path: null, symbols: [], reason };
}

/** Where a survey gave no result, or one that rules out every clean-up. */
function surveyFailures({ store, jobs }: Scope): Failure[] {
  return [...jobs].flatMap(([thread, { kind, repo, message }]): Failure[] => {
    if (!thread.startsWith("survey:") || repo === undefined) return [];
    const commit = thread.slice(-COMMIT_LENGTH);
    const survey = store.survey(repo, commit);
    if (survey) return survey.reportOnly ? [reportOnly(survey)] : [];
    const isReplaced = (store.head(repo)?.commit ?? commit) !== commit;
    if (isReplaced || kind === STEP_STARTED) return [];
    return [{ problem: kind === STEP_PARKED ? "blocked" : "error", repo, path: null, symbols: [], reason: message }];
  });
}

const isBlocked = ({ state, reason = "" }: UnitRow): boolean => state === "parked-blocked" && !waitsForBudget(reason);

function unitFailures({ store, units, openUnits }: Scope): Failure[] {
  const ended = units.filter(({ state }) => state === "done");
  return [...ended, ...openUnits.filter(isBlocked)].flatMap((unit): Failure[] => {
    const { repo, path, outcome = "blocked", reason = "No reason was stored" } = unit;
    if (outcome === "pr-opened" || outcome === "kept" || outcome === "rejected") return [];
    return [{ problem: outcome, repo, path, symbols: symbolsOf(store, unit), reason }];
  });
}

const hasNoVerdict = ({ status }: FindingRow): boolean => status === "candidate";

/** Why an investigation gave no verdict. Undefined if it did, or if it is only not finished yet. */
function stuckReason({ jobs }: Scope, row: FindingRow): string | undefined {
  if (!hasNoVerdict(row)) return undefined;
  if (row.reasons.length > 0) return row.reasons.join("; ");
  const job = jobs.get(investigationOf(row));
  return job?.kind === STEP_PARKED && !waitsForBudget(job.message) ? job.message : undefined;
}

function findingFailures(scope: Scope): Failure[] {
  return scope.findings.flatMap((row): Failure[] => {
    const reason = stuckReason(scope, row);
    if (reason === undefined) return [];
    const isBlocked = row.reasons.length === 0 || reason.startsWith("blocked");
    return [{ problem: isBlocked ? "blocked" : "error", repo: row.repo, path: row.path, symbols: [row.symbol], reason }];
  });
}

const DECIDED = {
  approved: "Approved. The crew goes on with it when it runs",
  rejected: "Rejected. The crew writes that down when it runs",
};

function waitingUnits({ store, openUnits }: Scope): Waiting["units"] {
  return openUnits
    .filter((unit) => !isUndecided(store, unit) && !isBlocked(unit))
    .map((unit) => {
      const decision = store.decision(unit.key) ?? null;
      const otherwise = unit.state === "working" ? "Under way" : "Not started yet";
      const reason = unit.state === "parked-approval" && decision ? DECIDED[decision] : (unit.reason ?? otherwise);
      return { ...nameOf(store, unit), decision, reason };
    });
}

function waitingOf(scope: Scope): Waiting {
  const { store, config, shift, findings } = scope;
  const { maxModelCalls, maxTirionRuns, maxOpenPrs } = config;
  const isUnfinished = (row: FindingRow) => {
    if (hasNoVerdict(row)) return stuckReason(scope, row) === undefined;
    return row.status === "dead" && row.unitKey === undefined && store.survey(row.repo, row.commit)?.reportOnly !== true;
  };
  const used = [
    { kind: "model", cap: maxModelCalls },
    { kind: "tirion", cap: maxTirionRuns },
  ] as const;
  return {
    units: waitingUnits(scope),
    fullRepos: shift.repos
      .map((repo) => ({ repo, open: store.prs({ repo, state: "open" }).length, cap: maxOpenPrs }))
      .filter(({ open, cap }) => open >= cap),
    budget: used.filter(({ kind, cap }) => store.use(shift.id, kind) >= cap).map(({ kind }) => kind),
    findings: findings.filter(isUnfinished).length,
    repos: shift.repos.filter((repo) => store.latestSurvey(repo) === undefined),
  };
}

function reposOf({ shift, jobs }: Scope): Report["repos"] {
  return shift.repos.map((repo) => {
    const prefix = `survey:${repo}@`;
    const surveys = [...jobs.keys()].filter((thread) => thread.startsWith(prefix));
    return { repo, commits: surveys.map((thread) => thread.slice(prefix.length)) };
  });
}

/**
 * The report of one shift, from stored rows and events only. Rows hold what is true now, so a decision or a pull request
 * that changed after the shift shows as it is now.
 */
export function buildReport(store: Store, shiftId: string, { config, now }: ReportOptions): Report {
  const shift = store.shift(shiftId);
  if (!shift) throw new Error(`No shift ${shiftId}`);
  const scope = scopeOf(store, config, shift);
  const pullRequests = pullRequestsOf(scope);
  const kept = keptOf(scope);
  const keptKeys = new Set(kept.map(({ repo, key }) => `${repo} ${key}`));
  const dead = scope.findings.filter(({ status, repo, key }) => status === "dead" && !keptKeys.has(`${repo} ${key}`));
  return {
    shiftId,
    fake: isFakeShift(shiftId),
    generatedAt: now.toISOString(),
    repos: reposOf(scope),
    counts: {
      found: scope.findings.length,
      kept: kept.length,
      dead: dead.length,
      replaced: scope.replaced,
      readyPrs: pullRequests.filter(isReady).length,
    },
    decisions: decisionsOf(scope),
    pullRequests,
    night: nightOf(scope),
    kept,
    failures: [...surveyFailures(scope), ...unitFailures(scope), ...findingFailures(scope)],
    waiting: waitingOf(scope),
  };
}
