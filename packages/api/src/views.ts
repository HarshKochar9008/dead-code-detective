import {
  type EventPage,
  type FindingDetail,
  type FindingPage,
  type FindingRow,
  FindingSummary,
  type FindingsQuery,
  type PrRow,
  type RepoStatus,
  type Status,
  type UnitDetail,
  type UnitRow,
  isReady,
} from "@dcd/contracts";
import { CREW_STOPPED, PLACE_KINDS, STEP_STARTED, stepOf } from "@dcd/crew";
import type { RepoConfig } from "@dcd/integrations";
import type { Store } from "@dcd/store";
import { z } from "zod";
import { HttpError } from "./http-error.ts";
import type { ApiOptions } from "./server.ts";

/** Drops the fields of a row that a list does not show. */
const WithoutEvidence = z.object(FindingSummary.omit({ unit: true }).shape);

/** The crew writes a heartbeat every 15 seconds, so three are missing by then. */
const STALE_MS = 45_000;

function crewState(store: Store, now: Date): Status["crew"] {
  const beat = store.lastHeartbeat();
  if (beat === undefined) return "never-started";
  const isFresh = now.getTime() - Date.parse(beat) <= STALE_MS;
  return isFresh && store.lastEvent(PLACE_KINDS)?.event.kind !== CREW_STOPPED ? "up" : "down";
}

export const isCrewUp = (store: Store, now: Date): boolean => crewState(store, now) === "up";

function runningStep(store: Store): Status["step"] {
  const event = store.lastEvent(PLACE_KINDS)?.event;
  if (event?.kind !== STEP_STARTED) return null;
  const { agent, repo = null, ref = null, message, ts } = event;
  return { name: stepOf(event) ?? "", agent, repo, ref, message, startedAt: ts };
}

function needsDecision(store: Store, { key, state }: UnitRow): boolean {
  return state === "parked-approval" && store.decision(key) === undefined;
}

function undecidedUnits(store: Store): UnitRow[] {
  return store.units({ state: "parked-approval" }).filter((unit) => needsDecision(store, unit));
}

function countsOf(store: Store): Status["counts"] {
  const statuses = store.findings().map(({ status }) => status);
  const countOf = (wanted: FindingRow["status"]) => statuses.filter((status) => status === wanted).length;
  const openPrs = store.prs({ state: "open" });
  return {
    findings: statuses.length,
    investigated: statuses.length - countOf("candidate"),
    dead: countOf("dead"),
    kept: countOf("kept"),
    needDecision: undecidedUnits(store).length,
    openPrs: openPrs.length,
    readyPrs: openPrs.filter(isReady).length,
  };
}

export function statusView({ store, config, fakes = false }: ApiOptions, now: Date): Status {
  const crew = crewState(store, now);
  const latestShift = store.shifts().at(-1) ?? null;
  const used = (kind: "model" | "tirion") => (latestShift ? store.use(latestShift.id, kind) : 0);
  return {
    crew,
    lastHeartbeat: store.lastHeartbeat() ?? null,
    fake: fakes,
    shift: store.activeShift() ?? null,
    latestShift,
    step: crew === "up" ? runningStep(store) : null,
    waitingCommands: store.commands().map(({ kind }) => kind),
    counts: countsOf(store),
    use: {
      model: { used: used("model"), cap: config.maxModelCalls },
      tirion: { used: used("tirion"), cap: config.maxTirionRuns },
    },
    lastEvent: store.lastSeq(),
  };
}

export function repoView(store: Store, { repo, branch, sonarProject, hold }: RepoConfig): RepoStatus {
  return {
    repo,
    branch: branch ?? null,
    sonarProject: sonarProject ?? null,
    hold: hold ?? null,
    head: store.head(repo) ?? null,
    survey: store.latestSurvey(repo) ?? null,
    openPrs: store.prs({ repo, state: "open" }).length,
  };
}

/** The newest pull request of each unit. */
function prsByUnit(store: Store, repo?: string): Map<string, PrRow> {
  return new Map(store.prs(repo === undefined ? {} : { repo }).map((pr) => [pr.unitKey, pr]));
}

function unitSummary(store: Store, unit: UnitRow, pr: PrRow | undefined): FindingSummary["unit"] {
  return {
    state: unit.state,
    outcome: unit.outcome ?? null,
    decision: store.decision(unit.key) ?? null,
    needsDecision: needsDecision(store, unit),
    pr: pr ? { number: pr.number, url: pr.url, state: pr.state, draft: pr.draft, gate: pr.gate } : null,
  };
}

export function findingsView(store: Store, query: FindingsQuery): FindingPage {
  const { limit, offset, needsDecision: onlyUndecided, ...filter } = query;
  const undecidedKeys = new Set(undecidedUnits(store).map(({ key }) => key));
  // Paged here, not in SQL, because whether a unit waits for a decision is worked out from several tables.
  const rows = store
    .findings({ ...filter, newestFirst: true })
    .filter(({ unitKey = "" }) => onlyUndecided === undefined || undecidedKeys.has(unitKey));
  const prs = prsByUnit(store);
  const items = rows.slice(offset, offset + limit).map((row): FindingSummary => {
    const unit = store.unit(row.unitKey ?? "");
    return { ...WithoutEvidence.parse(row), unit: unit ? unitSummary(store, unit, prs.get(unit.key)) : null };
  });
  return { items, total: rows.length, limit, offset };
}

function unitParts(store: Store, unit: UnitRow | undefined) {
  if (!unit) return { unit: null, decision: null, needsDecision: false, pr: null };
  const decision = store.decision(unit.key);
  const decidedAt = store.decidedAt(unit.key);
  return {
    unit,
    decision: decision && decidedAt !== undefined ? { decision, decidedAt } : null,
    needsDecision: needsDecision(store, unit),
    pr: prsByUnit(store, unit.repo).get(unit.key) ?? null,
  };
}

/** The same code in two repositories has the same key, so a key alone can mean several findings. */
function findingOf(store: Store, key: string, repo: string | undefined): FindingRow {
  const rows = store.findings({ key, ...(repo !== undefined && { repo }) });
  const [row] = rows;
  if (!row) throw new HttpError(404, `There is no finding with the key ${key} in ${repo ?? "any repository"}`);
  if (rows.length === 1) return row;
  const candidates = rows.map(({ repo: each, path, symbol }) => ({ repo: each, path, symbol }));
  throw new HttpError(409, "Several repositories have this finding. Name one with ?repo=", { candidates });
}

export function findingView(store: Store, key: string, repo: string | undefined): FindingDetail {
  const finding = findingOf(store, key, repo);
  const { unitKey } = finding;
  const refs = unitKey === undefined ? [key] : [key, unitKey];
  return { finding, ...unitParts(store, store.unit(unitKey ?? "")), history: store.eventsAbout(finding.repo, refs) };
}

export function unitView(store: Store, key: string): UnitDetail {
  const unit = store.unit(key);
  if (!unit) throw new HttpError(404, `There is no change with the key ${key}`);
  const { repo, findingKeys } = unit;
  return {
    ...unitParts(store, unit),
    unit,
    findings: findingKeys.flatMap((each) => store.finding(repo, each) ?? []),
    history: store.eventsAbout(repo, [key, ...findingKeys]),
  };
}

export function eventsView(store: Store, after: number, limit: number): EventPage {
  const items = store.eventsAfter(after, limit);
  return { items, next: items.at(-1)?.seq ?? after, last: store.lastSeq() };
}
