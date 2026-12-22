import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  ActivityEvent,
  Command,
  Commit,
  type Confidence,
  Decision,
  FindingRow,
  type FindingType,
  PrRow,
  Shift,
  SurveyRow,
  Timestamp,
  UnitRow,
} from "@dcd/contracts";
import { z } from "zod";
import { openDatabase } from "./db.ts";

export { Decision } from "@dcd/contracts";

export type UseKind = "model" | "tirion";

export interface FindingFilter {
  repo?: string;
  key?: string;
  type?: FindingType;
  confidence?: Confidence;
  status?: FindingRow["status"];
  /** The most recently changed first, and of those changed at once the one stored later. Otherwise in stored order. */
  newestFirst?: boolean;
}

export interface StateFilter<State> {
  repo?: string;
  state?: State;
}

export interface EventFilter {
  repo?: string;
  threadId?: string;
}

/** The newest commit of a repository's main branch, as last seen. */
export const Head = z.strictObject({ commit: Commit, checkedAt: Timestamp });
export type Head = z.infer<typeof Head>;

/**
 * What the crew did to a branch of the remote. Both are ours: a kill can come after the push and before it is known
 * that `intended` arrived.
 */
export const Push = z.strictObject({ pushed: Commit.nullable(), intended: Commit });
export type Push = z.infer<typeof Push>;

type Params = Record<string, SQLInputValue>;

const JsonRow = z.object({ data: z.string() });
const SeqRow = z.object({ seq: z.int() });
const EventRow = JsonRow.extend(SeqRow.shape);
const DecisionRow = z.object({ decision: Decision, decidedAt: Timestamp });
const HeartbeatRow = z.object({ at: Timestamp });
const TotalRow = z.object({ total: z.int() });
const ShiftIdRow = z.object({ shiftId: z.string() });

function parseData<T>(schema: z.ZodType<T>, row: unknown): T {
  return schema.parse(JSON.parse(JsonRow.parse(row).data));
}

/** The app database. Every row is checked against its schema when written and again when read. */
export class Store {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  close(): void {
    this.#db.close();
  }

  /** Keeps every write of `work` or, if it throws or the process dies, none. It cannot be nested. */
  transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  createShift(shift: Omit<Shift, "endedAt">): void {
    const row = Shift.parse({ ...shift, endedAt: null });
    this.#run("INSERT INTO shifts (id, data) VALUES (:id, :data)", { id: row.id, data: JSON.stringify(row) });
  }

  /** Ending a shift again keeps the first end time, so the step that ends it is safe to repeat. */
  endShift(id: string, at: string): void {
    const changed = this.#run(
      `UPDATE shifts SET data = json_set(data, '$.endedAt', coalesce(json_extract(data, '$.endedAt'), :at))
       WHERE id = :id`,
      { id, at: Timestamp.parse(at) },
    );
    if (changed === 0) throw new Error(`No shift ${id}`);
  }

  shift(id: string): Shift | undefined {
    return this.#read(Shift, "SELECT data FROM shifts WHERE id = :id", { id })[0];
  }

  /** Oldest first. */
  shifts(): Shift[] {
    // Compared as times, because as text "00.500Z" would sort before "00Z".
    return this.#read(Shift, "SELECT data FROM shifts ORDER BY julianday(json_extract(data, '$.startedAt')), rowid");
  }

  activeShift(): Shift | undefined {
    return this.shifts().findLast(({ endedAt }) => endedAt === null);
  }

  enqueueCommand(kind: Command["kind"], payload: Command["payload"]): void {
    const row = Command.omit({ id: true }).parse({ kind, payload, createdAt: new Date().toISOString() });
    this.#run("INSERT INTO commands (kind, payload, createdAt) VALUES (:kind, :payload, :createdAt)", {
      ...row,
      payload: JSON.stringify(row.payload),
    });
  }

  /** The commands that the crew has not taken yet, oldest first. */
  commands(): Command[] {
    return this.#read(
      Command,
      `SELECT json_object('id', id, 'kind', kind, 'payload', json(payload), 'createdAt', createdAt) AS data
       FROM commands ORDER BY id`,
    );
  }

  /** Removes the oldest command and returns it. Two processes never get the same one. */
  takeCommand(): Command | undefined {
    return this.#read(
      Command,
      `DELETE FROM commands WHERE id = (SELECT min(id) FROM commands)
       RETURNING json_object('id', id, 'kind', kind, 'payload', json(payload), 'createdAt', createdAt) AS data`,
    )[0];
  }

  upsertFinding(finding: FindingRow): void {
    const row = FindingRow.parse(finding);
    this.#run(
      `INSERT INTO findings (repo, key, data) VALUES (:repo, :key, :data)
       ON CONFLICT (repo, key) DO UPDATE SET data = excluded.data`,
      { repo: row.repo, key: row.key, data: JSON.stringify(row) },
    );
  }

  finding(repo: string, key: string): FindingRow | undefined {
    return this.#read(FindingRow, "SELECT data FROM findings WHERE repo = :repo AND key = :key", { repo, key })[0];
  }

  findings({ repo, key, type, confidence, status, newestFirst = false }: FindingFilter = {}): FindingRow[] {
    return this.#read(
      FindingRow,
      `SELECT data FROM findings
       WHERE (:repo IS NULL OR repo = :repo)
         AND (:key IS NULL OR key = :key)
         AND (:type IS NULL OR json_extract(data, '$.type') = :type)
         AND (:confidence IS NULL OR json_extract(data, '$.confidence') = :confidence)
         AND (:status IS NULL OR json_extract(data, '$.status') = :status)
       ORDER BY ${newestFirst ? "json_extract(data, '$.updatedAt') DESC, rowid DESC" : "rowid"}`,
      {
        repo: repo ?? null,
        key: key ?? null,
        type: type ?? null,
        confidence: confidence ?? null,
        status: status ?? null,
      },
    );
  }

  upsertSurvey(survey: SurveyRow): void {
    const row = SurveyRow.parse(survey);
    this.#run(
      `INSERT INTO surveys (repo, commitId, data) VALUES (:repo, :commit, :data)
       ON CONFLICT (repo, commitId) DO UPDATE SET data = excluded.data`,
      { repo: row.repo, commit: row.commit, data: JSON.stringify(row) },
    );
  }

  survey(repo: string, commit: string): SurveyRow | undefined {
    const sql = "SELECT data FROM surveys WHERE repo = :repo AND commitId = :commit";
    return this.#read(SurveyRow, sql, { repo, commit })[0];
  }

  /** The survey of this repository that finished last. */
  latestSurvey(repo: string): SurveyRow | undefined {
    return this.#read(
      SurveyRow,
      `SELECT data FROM surveys WHERE repo = :repo
       ORDER BY julianday(json_extract(data, '$.finishedAt')) DESC, rowid DESC LIMIT 1`,
      { repo },
    )[0];
  }

  upsertUnit(unit: UnitRow): void {
    const row = UnitRow.parse(unit);
    this.#run(
      "INSERT INTO units (key, data) VALUES (:key, :data) ON CONFLICT (key) DO UPDATE SET data = excluded.data",
      { key: row.key, data: JSON.stringify(row) },
    );
  }

  unit(key: string): UnitRow | undefined {
    return this.#read(UnitRow, "SELECT data FROM units WHERE key = :key", { key })[0];
  }

  units({ repo, state }: StateFilter<UnitRow["state"]> = {}): UnitRow[] {
    return this.#read(
      UnitRow,
      `SELECT data FROM units
       WHERE (:repo IS NULL OR json_extract(data, '$.repo') = :repo)
         AND (:state IS NULL OR json_extract(data, '$.state') = :state)
       ORDER BY rowid`,
      { repo: repo ?? null, state: state ?? null },
    );
  }

  upsertPr(pr: PrRow): void {
    const row = PrRow.parse(pr);
    this.#run(
      `INSERT INTO prs (repo, number, data) VALUES (:repo, :number, :data)
       ON CONFLICT (repo, number) DO UPDATE SET data = excluded.data`,
      { repo: row.repo, number: row.number, data: JSON.stringify(row) },
    );
  }

  pr(repo: string, number: number): PrRow | undefined {
    return this.#read(PrRow, "SELECT data FROM prs WHERE repo = :repo AND number = :number", { repo, number })[0];
  }

  prs({ repo, state }: StateFilter<PrRow["state"]> = {}): PrRow[] {
    return this.#read(
      PrRow,
      `SELECT data FROM prs
       WHERE (:repo IS NULL OR repo = :repo)
         AND (:state IS NULL OR json_extract(data, '$.state') = :state)
       ORDER BY rowid`,
      { repo: repo ?? null, state: state ?? null },
    );
  }

  /** The first decision on a unit wins. `current` is the one that counts, whoever made it. */
  decide(unitKey: string, decision: Decision, at: string): { applied: boolean; current: Decision } {
    const changed = this.#run(
      `INSERT INTO decisions (unitKey, decision, decidedAt) VALUES (:unitKey, :decision, :at)
       ON CONFLICT (unitKey) DO NOTHING`,
      { unitKey, decision: Decision.parse(decision), at: Timestamp.parse(at) },
    );
    return { applied: changed === 1, current: this.decision(unitKey) ?? decision };
  }

  decision(unitKey: string): Decision | undefined {
    return this.#decisionRow(unitKey)?.decision;
  }

  decidedAt(unitKey: string): string | undefined {
    return this.#decisionRow(unitKey)?.decidedAt;
  }

  #decisionRow(unitKey: string) {
    const row = this.#first("SELECT decision, decidedAt FROM decisions WHERE unitKey = :unitKey", { unitKey });
    return DecisionRow.optional().parse(row);
  }

  setHead(repo: string, commit: string, checkedAt: string): void {
    this.#run(
      `INSERT INTO heads (repo, commitId, checkedAt) VALUES (:repo, :commit, :checkedAt)
       ON CONFLICT (repo) DO UPDATE SET commitId = excluded.commitId, checkedAt = excluded.checkedAt`,
      { repo, ...Head.parse({ commit, checkedAt }) },
    );
  }

  head(repo: string): Head | undefined {
    const sql = "SELECT json_object('commit', commitId, 'checkedAt', checkedAt) AS data FROM heads WHERE repo = :repo";
    return this.#read(Head, sql, { repo })[0];
  }

  /** Save it before the push with the new `intended`, and after it with both the same. */
  setPush(repo: string, branch: string, push: Push): void {
    this.#run(
      `INSERT INTO pushes (repo, branch, pushed, intended) VALUES (:repo, :branch, :pushed, :intended)
       ON CONFLICT (repo, branch) DO UPDATE SET pushed = excluded.pushed, intended = excluded.intended`,
      { repo, branch, ...Push.parse(push) },
    );
  }

  push(repo: string, branch: string): Push | undefined {
    const sql = `SELECT json_object('pushed', pushed, 'intended', intended) AS data FROM pushes
                 WHERE repo = :repo AND branch = :branch`;
    return this.#read(Push, sql, { repo, branch })[0];
  }

  /** Hides a finding until its code changes. A new code hash replaces the old one. */
  suppress(repo: string, findingKey: string, codeHash: string): void {
    this.#run(
      `INSERT INTO suppressions (repo, findingKey, codeHash) VALUES (:repo, :findingKey, :codeHash)
       ON CONFLICT (repo, findingKey) DO UPDATE SET codeHash = excluded.codeHash`,
      { repo, findingKey, codeHash },
    );
  }

  isSuppressed(repo: string, findingKey: string, codeHash: string): boolean {
    const row = this.#first(
      "SELECT 1 FROM suppressions WHERE repo = :repo AND findingKey = :findingKey AND codeHash = :codeHash",
      { repo, findingKey, codeHash },
    );
    return row !== undefined;
  }

  heartbeat(at: string): void {
    this.#run("INSERT INTO heartbeat (id, at) VALUES (1, :at) ON CONFLICT (id) DO UPDATE SET at = excluded.at", {
      at: Timestamp.parse(at),
    });
  }

  lastHeartbeat(): string | undefined {
    const row = this.#first("SELECT at FROM heartbeat");
    return HeartbeatRow.optional().parse(row)?.at;
  }

  /** Counts one more use and returns the new total. */
  countUse(shiftId: string, kind: UseKind): number {
    const row = this.#first(
      `INSERT INTO uses (shiftId, kind, total) VALUES (:shiftId, :kind, 1)
       ON CONFLICT (shiftId, kind) DO UPDATE SET total = total + 1 RETURNING total`,
      { shiftId, kind },
    );
    return TotalRow.parse(row).total;
  }

  use(shiftId: string, kind: UseKind): number {
    const row = this.#first("SELECT total FROM uses WHERE shiftId = :shiftId AND kind = :kind", { shiftId, kind });
    return TotalRow.optional().parse(row)?.total ?? 0;
  }

  /**
   * Stores an event unless its id is already stored, and says whether it was new.
   * Emit events through `createEventLog` instead: it removes secrets and writes the log files.
   */
  appendEvent(event: ActivityEvent): boolean {
    const row = ActivityEvent.parse(event);
    const changed = this.#run(
      "INSERT INTO events (id, shiftId, data) VALUES (:id, :shiftId, :data) ON CONFLICT (id) DO NOTHING",
      { id: row.id, shiftId: row.shiftId, data: JSON.stringify(row) },
    );
    return changed === 1;
  }

  event(id: string): ActivityEvent | undefined {
    return this.#read(ActivityEvent, "SELECT data FROM events WHERE id = :id", { id })[0];
  }

  /** The newest event of any of these kinds. */
  lastEvent(
    kinds: readonly string[],
    { repo, threadId }: EventFilter = {},
  ): { seq: number; event: ActivityEvent } | undefined {
    const row = this.#first(
      `SELECT seq, data FROM events
       WHERE json_extract(data, '$.kind') IN (SELECT value FROM json_each(:kinds))
         AND (:repo IS NULL OR json_extract(data, '$.repo') = :repo)
         AND (:threadId IS NULL OR json_extract(data, '$.threadId') = :threadId)
       ORDER BY seq DESC LIMIT 1`,
      { kinds: JSON.stringify(kinds), repo: repo ?? null, threadId: threadId ?? null },
    );
    return row === undefined ? undefined : { seq: EventRow.parse(row).seq, event: parseData(ActivityEvent, row) };
  }

  events(shiftId: string): ActivityEvent[] {
    return this.#read(ActivityEvent, "SELECT data FROM events WHERE shiftId = :shiftId ORDER BY seq", { shiftId });
  }

  eventsAfter(seq: number, limit: number): { seq: number; event: ActivityEvent }[] {
    return this.#all("SELECT seq, data FROM events WHERE seq > :seq ORDER BY seq LIMIT :limit", { seq, limit }).map(
      (row) => ({ seq: EventRow.parse(row).seq, event: parseData(ActivityEvent, row) }),
    );
  }

  /** The number of the newest event, or 0 if there is none. */
  lastSeq(): number {
    return SeqRow.parse(this.#first("SELECT coalesce(max(seq), 0) AS seq FROM events")).seq;
  }

  /** Every event of a repository that refers to one of these findings or units, oldest first. */
  eventsAbout(repo: string, refs: readonly string[]): ActivityEvent[] {
    return this.#read(
      ActivityEvent,
      `SELECT data FROM events
       WHERE json_extract(data, '$.ref') IN (SELECT value FROM json_each(:refs))
         AND json_extract(data, '$.repo') = :repo
       ORDER BY seq`,
      { repo, refs: JSON.stringify(refs) },
    );
  }

  /** Every shift that has events, in order of its first one. */
  eventShiftIds(): string[] {
    return this.#all("SELECT shiftId FROM events GROUP BY shiftId ORDER BY min(seq)").map(
      (row) => ShiftIdRow.parse(row).shiftId,
    );
  }

  /** Returns how many rows changed. */
  #run(sql: string, params: Params): number {
    return Number(this.#db.prepare(sql).run(params).changes);
  }

  #all(sql: string, params: Params = {}): unknown[] {
    return this.#db.prepare(sql).all(params);
  }

  #first(sql: string, params: Params = {}): unknown {
    return this.#all(sql, params)[0];
  }

  #read<T>(schema: z.ZodType<T>, sql: string, params: Params = {}): T[] {
    return this.#all(sql, params).map((row) => parseData(schema, row));
  }
}

/** Opens `dir/app.sqlite`. The crew and the API can have it open at the same time. */
export function openStore(dir: string): Store {
  return new Store(openDatabase(dir));
}
