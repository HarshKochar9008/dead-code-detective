import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Confidence, type FindingRow, type Patch, type PrRow, Report, type UnitRow, unitKey } from "@dcd/contracts";
import { type Store, openStore } from "@dcd/store";
import { type CrewConfig, buildReport, readConfig, threadId } from "../src/index.ts";
import { suspect } from "./night.ts";
import { check, commit, finding, repo, survey } from "./workflow-helpers.ts";

export const SHIFT = "2026-12-17T18-30-00-000Z-1";

/** A moment of the night in UTC. Hours below 12 are on the next day. */
export function at(clock: string): string {
  const day = Number(clock.slice(0, 2)) < 12 ? "18" : "17";
  return `2026-12-${day}T${clock}:00.000Z`;
}

/** A store that a test fills as the crew would, at times of its own choice. */
export class Records {
  readonly dir = mkdtempSync(join(tmpdir(), "dcd-report-"));
  readonly store: Store = openStore(this.dir);
  readonly shiftId: string;
  #events = 0;

  constructor(shiftId = SHIFT, repos = [repo]) {
    this.shiftId = shiftId;
    this.store.createShift({ id: shiftId, repos, startedAt: at("18:30"), endsAt: at("01:30") });
  }

  note(clock: string, kind: string, message: string, extra: { id?: string; threadId?: string; ref?: string } = {}): void {
    const id = `${kind}:${++this.#events}`;
    this.store.appendEvent({ id, ts: at(clock), shiftId: this.shiftId, agent: "system", repo, kind, message, ...extra });
  }

  /** The events of a step. Without an end it never finished. */
  step(thread: string, name: string, from: string, to?: string, attempt = 1): void {
    const ref = thread.split(":")[2];
    const extra = { threadId: thread, ...(ref !== undefined && { ref }) };
    const id = `${thread}:${name}:${attempt}`;
    this.note(from, "step.started", `Started ${name}`, { ...extra, id: `${id}:started` });
    if (to !== undefined) this.note(to, "step.finished", `Finished ${name}`, { ...extra, id: `${id}:finished` });
  }

  resumed(clock: string, downtimeMs: number): void {
    this.note(clock, "crew.started", "The crew has started");
    this.note(clock, "shift.resumed", `The crew was down for a while (downtimeMs ${downtimeMs}) and goes on with the shift`);
  }

  surveyed(candidates = 1): void {
    this.store.upsertSurvey(survey({ candidates }));
    this.step(threadId("survey", repo, commit), "record", "18:30", "18:31");
  }

  /** A finding that was investigated in this shift. */
  finding(symbol: string, extra: Partial<FindingRow> = {}): FindingRow {
    const row = finding(suspect(symbol), { status: "dead", confidence: "high", reasons: ["nothing uses it"], ...extra });
    this.store.upsertFinding(row);
    this.step(threadId("investigate", row.repo, row.commit, row.key), "record", "18:40", "18:41");
    return row;
  }

  /** A finding with its unit, which was worked on in this shift. */
  unit(symbol: string, confidence: Confidence, extra: Partial<UnitRow> = {}): UnitRow {
    const { path } = suspect(symbol);
    const key = unitKey({ repo, commit }, path, confidence);
    const row = this.finding(symbol, { confidence, unitKey: key });
    const unit: UnitRow = {
      key,
      repo,
      commit,
      path,
      confidence,
      findingKeys: [row.key],
      state: "queued",
      updatedAt: at("19:00"),
      ...extra,
    };
    this.store.upsertUnit(unit);
    this.step(threadId("cleanup", repo, commit, key), "patch", "18:50", "18:51");
    return unit;
  }

  pr(number: number, unit: UnitRow, extra: Partial<PrRow> = {}): void {
    this.store.upsertPr({
      repo,
      number,
      url: `https://github.com/owner/a/pull/${number}`,
      unitKey: unit.key,
      branch: "dead-code/x",
      state: "open",
      draft: true,
      gate: "pending",
      updatedAt: at("19:30"),
      ...extra,
    });
  }

  /** Builds the report, and checks it against its schema. */
  report(config: Partial<CrewConfig> = {}): Report {
    const options = { config: { ...readConfig({}), ...config }, now: new Date(at("08:00")) };
    return Report.parse(buildReport(this.store, this.shiftId, options));
  }

  close(): void {
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export function patchOf({ key }: UnitRow): Patch {
  return {
    unitKey: key,
    branch: "dead-code/x",
    baseCommit: commit,
    commit,
    files: ["src/a.ts"],
    diff: "-gone",
    added: 1,
    removed: 14,
    tirionSession: "s",
    vortex: "clean",
  };
}

export function validationOf(ok: boolean) {
  return { ok, baseline: [check("tests", "pass", 3)], after: [check("tests", ok ? "pass" : "fail", 3)] };
}
