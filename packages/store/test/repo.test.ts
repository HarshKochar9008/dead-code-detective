import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type ActivityEvent,
  type FindingRow,
  type PrRow,
  type SurveyRow,
  type UnitRow,
  findingKey,
  unitKey,
} from "@dcd/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db.ts";
import { type Store, openStore } from "../src/index.ts";
import { makeTempDir, removeDir, time } from "./helpers.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const later = "2026-12-17T19:00:00.000Z";

function finding(symbol: string, extra: Partial<FindingRow> = {}): FindingRow {
  return {
    repo: "owner/a",
    commit,
    key: findingKey("unused-export", "src/a.ts", symbol),
    type: "unused-export",
    path: "src/a.ts",
    symbol,
    detail: "never imported",
    codeHash: "hash1",
    status: "candidate",
    confidence: null,
    reasons: [],
    updatedAt: time,
    ...extra,
  };
}

function unit(path: string, extra: Partial<UnitRow> = {}): UnitRow {
  return {
    key: unitKey({ repo: "owner/a", commit }, path, "high"),
    repo: "owner/a",
    commit,
    path,
    confidence: "high",
    findingKeys: [finding("foo").key],
    state: "queued",
    updatedAt: time,
    ...extra,
  };
}

function pr(number: number, extra: Partial<PrRow> = {}): PrRow {
  return {
    repo: "owner/a",
    number,
    url: `https://github.com/owner/a/pull/${number}`,
    unitKey: unit("src/a.ts").key,
    branch: "dead-code/x",
    state: "open",
    draft: true,
    gate: "pending",
    updatedAt: time,
    ...extra,
  };
}

function event(id: string, shiftId = "s1"): ActivityEvent {
  return { id, ts: time, shiftId, agent: "scout", kind: "scan", message: `event ${id}` };
}

function shift(id: string, startedAt = time) {
  return { id, repos: ["owner/a"], startedAt, endsAt: "2026-12-18T01:30:00.000Z" };
}

let dir: string;
let store: Store;

beforeEach(() => {
  dir = makeTempDir();
  store = openStore(dir);
});

afterEach(() => {
  store.close();
  removeDir(dir);
});

describe("opening", () => {
  it("creates the folder, and keeps the data when opened again", () => {
    const nested = join(dir, "not", "there");
    const first = openStore(nested);
    first.upsertFinding(finding("foo"));
    first.decide("u1", "approved", time);
    first.close();

    const second = openStore(nested);
    expect(second.findings()).toEqual([finding("foo")]);
    expect(second.decision("u1")).toBe("approved");
    second.close();
  });

  it("sets WAL, the busy timeout and foreign keys", () => {
    const db = openDatabase(dir);
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.close();
  });

  it("fails at once on a file that is not a database", () => {
    const broken = join(dir, "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "app.sqlite"), "not a database".repeat(100));
    expect(() => openStore(broken)).toThrow(/not a database/);
  });

  it("refuses to return a stored row that does not match its schema", () => {
    store.upsertFinding(finding("foo"));
    const db = new DatabaseSync(join(dir, "app.sqlite"));
    db.exec("UPDATE findings SET data = json_set(data, '$.status', 'alive')");
    db.close();
    expect(() => store.findings()).toThrow(/status/);
  });
});

describe("pushes", () => {
  const other = "f".repeat(40);

  it("keeps the last one of each branch, also when opened again", () => {
    expect(store.push("owner/a", "dead-code/x")).toBeUndefined();
    store.setPush("owner/a", "dead-code/x", { pushed: null, intended: commit });
    store.setPush("owner/a", "dead-code/x", { pushed: commit, intended: other });
    store.setPush("owner/b", "dead-code/x", { pushed: other, intended: other });
    const second = openStore(dir);
    expect(second.push("owner/a", "dead-code/x")).toEqual({ pushed: commit, intended: other });
    expect(second.push("owner/b", "dead-code/x")).toEqual({ pushed: other, intended: other });
    expect(second.push("owner/a", "dead-code/y")).toBeUndefined();
    second.close();
  });

  it("refuses what is not a commit", () => {
    expect(() => store.setPush("owner/a", "dead-code/x", { pushed: null, intended: "main" })).toThrow();
    expect(store.push("owner/a", "dead-code/x")).toBeUndefined();
  });
});

describe("shifts", () => {
  it("has no active shift at first", () => {
    expect(store.activeShift()).toBeUndefined();
    expect(store.shift("s1")).toBeUndefined();
    expect(store.shifts()).toEqual([]);
  });

  it("returns the newest shift that has not ended", () => {
    store.createShift(shift("newer", "2026-12-17T19:00:00.500Z"));
    store.createShift(shift("older", "2026-12-17T19:00:00Z"));
    expect(store.activeShift()).toEqual({ ...shift("newer", "2026-12-17T19:00:00.500Z"), endedAt: null });

    store.endShift("newer", later);
    expect(store.activeShift()?.id).toBe("older");
    expect(store.shift("newer")?.endedAt).toBe(later);
    expect(store.shifts().map(({ id }) => id)).toEqual(["older", "newer"]);
  });

  it("keeps the first end time", () => {
    store.createShift(shift("s1"));
    store.endShift("s1", time);
    store.endShift("s1", later);
    expect(store.shift("s1")?.endedAt).toBe(time);
  });

  it("rejects a repeated id, an id that is not a plain name, and ending a shift that does not exist", () => {
    store.createShift(shift("s1"));
    expect(() => store.createShift(shift("s1"))).toThrow(/UNIQUE/);
    expect(() => store.createShift(shift("../s1"))).toThrow();
    expect(() => store.endShift("s2", time)).toThrow(/s2/);
    expect(store.shifts()).toHaveLength(1);
  });
});

describe("commands", () => {
  it("hands out each command once, oldest first", () => {
    store.enqueueCommand("start", { repos: ["owner/a"], hours: 7 });
    store.enqueueCommand("stop", {});

    const first = store.takeCommand();
    expect(first).toMatchObject({ kind: "start", payload: { repos: ["owner/a"], hours: 7 } });
    expect(store.takeCommand()).toMatchObject({ kind: "stop", payload: {} });
    expect(store.takeCommand()).toBeUndefined();

    store.enqueueCommand("stop", {});
    expect(store.takeCommand()?.id).toBeGreaterThan((first?.id ?? 0) + 1);
  });
});

describe("waiting commands", () => {
  it("can be looked at without taking them", () => {
    store.enqueueCommand("start", { repos: ["owner/a"] });
    store.enqueueCommand("stop", {});
    expect(store.commands().map(({ kind }) => kind)).toEqual(["start", "stop"]);
    expect(store.takeCommand()).toMatchObject({ kind: "start", payload: { repos: ["owner/a"] } });
    expect(store.commands()).toMatchObject([{ kind: "stop", payload: {} }]);
  });
});

describe("findings", () => {
  it("gives the newest first when asked, the one stored later first at the same time", () => {
    const times = { a: "2026-12-17T19:00:00.000Z", b: "2026-12-17T21:00:00.000Z", c: "2026-12-17T20:00:00.000Z", d: "2026-12-17T20:00:00.000Z" };
    for (const [symbol, updatedAt] of Object.entries(times)) store.upsertFinding(finding(symbol, { updatedAt }));
    expect(store.findings({ newestFirst: true }).map(({ symbol }) => symbol)).toEqual(["b", "d", "c", "a"]);
    expect(store.findings().map(({ symbol }) => symbol)).toEqual(["a", "b", "c", "d"]);
  });

  it("finds a key in every repository that has it", () => {
    for (const repo of ["owner/a", "owner/b"]) store.upsertFinding(finding("foo", { repo }));
    store.upsertFinding(finding("bar"));
    expect(store.findings({ key: finding("foo").key }).map(({ repo }) => repo)).toEqual(["owner/a", "owner/b"]);
  });

  it("stores the same key separately for each repository", () => {
    const a = finding("foo");
    const b = finding("foo", { repo: "owner/b", detail: "other repository" });
    store.upsertFinding(a);
    store.upsertFinding(b);
    expect(store.finding("owner/a", a.key)).toEqual(a);
    expect(store.finding("owner/b", a.key)).toEqual(b);
    expect(store.finding("owner/c", a.key)).toBeUndefined();
  });

  it("replaces the whole row on a second write", () => {
    store.upsertFinding(finding("foo", { line: 3 }));
    const changed = finding("foo", { status: "dead", confidence: "high", updatedAt: later });
    store.upsertFinding(changed);
    expect(store.findings()).toEqual([changed]);
  });

  it("filters by type, confidence, repository and status, alone and together", () => {
    store.upsertFinding(finding("a", { status: "dead", confidence: "high" }));
    store.upsertFinding(finding("b", { status: "dead", confidence: "low", type: "unused-env" }));
    store.upsertFinding(finding("c", { repo: "owner/b", status: "dead", confidence: "high" }));
    store.upsertFinding(finding("d"));
    const symbols = (filter?: Parameters<Store["findings"]>[0]) => store.findings(filter).map(({ symbol }) => symbol);

    expect(symbols()).toEqual(["a", "b", "c", "d"]);
    expect(symbols({ type: "unused-env" })).toEqual(["b"]);
    expect(symbols({ confidence: "high" })).toEqual(["a", "c"]);
    expect(symbols({ repo: "owner/b" })).toEqual(["c"]);
    expect(symbols({ status: "candidate" })).toEqual(["d"]);
    expect(symbols({ repo: "owner/a", confidence: "high" })).toEqual(["a"]);
  });

  it("rejects an invalid row before storing it", () => {
    expect(() => store.upsertFinding(finding("foo", { updatedAt: "yesterday" }))).toThrow(/updatedAt/);
    expect(store.findings()).toEqual([]);
  });
});

describe("units", () => {
  it("stores, replaces and filters units", () => {
    const a = unit("src/a.ts");
    const b = unit("src/b.ts", { repo: "owner/b" });
    store.upsertUnit(a);
    store.upsertUnit(b);
    const done: UnitRow = { ...a, state: "done", outcome: "kept", reason: "still used", updatedAt: later };
    store.upsertUnit(done);

    expect(store.unit(a.key)).toEqual(done);
    expect(store.unit("missing")).toBeUndefined();
    expect(store.units()).toEqual([done, b]);
    expect(store.units({ state: "queued" })).toEqual([b]);
    expect(store.units({ repo: "owner/a" })).toEqual([done]);
    expect(store.units({ repo: "owner/a", state: "queued" })).toEqual([]);
  });
});

describe("pull requests", () => {
  it("stores, replaces and filters pull requests", () => {
    const other = pr(1, { repo: "owner/b" });
    store.upsertPr(pr(1));
    store.upsertPr(other);
    const merged = pr(1, { state: "merged", draft: false, gate: "passed", updatedAt: later });
    store.upsertPr(merged);

    expect(store.pr("owner/a", 1)).toEqual(merged);
    expect(store.pr("owner/a", 2)).toBeUndefined();
    expect(store.prs()).toEqual([merged, other]);
    expect(store.prs({ state: "open" })).toEqual([other]);
    expect(store.prs({ repo: "owner/a" })).toEqual([merged]);
  });
});

describe("decisions", () => {
  it("keeps the first decision and tells the second caller about it", () => {
    const secondTab = openStore(dir);
    expect(store.decision("u1")).toBeUndefined();
    expect(store.decide("u1", "approved", time)).toEqual({ applied: true, current: "approved" });
    expect(secondTab.decide("u1", "rejected", time)).toEqual({ applied: false, current: "approved" });
    expect(secondTab.decision("u1")).toBe("approved");
    expect(store.decidedAt("u1")).toBe(time);
    expect(store.decidedAt("u3")).toBeUndefined();
    expect(store.decide("u2", "rejected", time)).toEqual({ applied: true, current: "rejected" });
    secondTab.close();
  });

  it("rejects a decision time that is not UTC", () => {
    expect(() => store.decide("u1", "approved", "today")).toThrow();
    expect(store.decision("u1")).toBeUndefined();
  });
});

describe("suppression", () => {
  it("lasts until the code changes, in that repository only", () => {
    store.suppress("owner/a", "k", "hash1");
    expect(store.isSuppressed("owner/a", "k", "hash1")).toBe(true);
    expect(store.isSuppressed("owner/a", "k", "hash2")).toBe(false);
    expect(store.isSuppressed("owner/b", "k", "hash1")).toBe(false);
  });

  it("keeps only the newest code hash", () => {
    store.suppress("owner/a", "k", "hash1");
    store.suppress("owner/a", "k", "hash2");
    expect(store.isSuppressed("owner/a", "k", "hash1")).toBe(false);
    expect(store.isSuppressed("owner/a", "k", "hash2")).toBe(true);
  });
});

describe("heartbeat and use counts", () => {
  it("remembers the last heartbeat", () => {
    expect(store.lastHeartbeat()).toBeUndefined();
    store.heartbeat(time);
    store.heartbeat(later);
    expect(store.lastHeartbeat()).toBe(later);
    expect(() => store.heartbeat("now")).toThrow();
  });

  it("counts each kind for each shift, and reads without counting", () => {
    expect(store.use("s1", "model")).toBe(0);
    expect(store.countUse("s1", "model")).toBe(1);
    expect(store.countUse("s1", "model")).toBe(2);
    expect(store.countUse("s1", "tirion")).toBe(1);
    expect(store.countUse("s2", "model")).toBe(1);
    expect(store.use("s1", "model")).toBe(2);
    expect(store.use("s1", "model")).toBe(2);
  });
});

describe("surveys", () => {
  const otherCommit = "f".repeat(40);
  const survey = (extra: Partial<SurveyRow> = {}): SurveyRow => ({
    repo: "owner/a",
    commit,
    baseline: [{ name: "tests", status: "pass", tests: 3, ms: 5, tail: "" }],
    reportOnly: false,
    hasTests: true,
    candidates: 2,
    finishedAt: time,
    ...extra,
  });

  it("keeps one per repository and commit, and replaces it on a second write", () => {
    store.upsertSurvey(survey());
    store.upsertSurvey(survey({ repo: "owner/b", candidates: 7 }));
    store.upsertSurvey(survey({ reportOnly: true }));
    expect(store.survey("owner/a", commit)).toEqual(survey({ reportOnly: true }));
    expect(store.survey("owner/b", commit)?.candidates).toBe(7);
    expect(store.survey("owner/a", otherCommit)).toBeUndefined();
  });

  it("gives the one that finished last in a repository", () => {
    expect(store.latestSurvey("owner/a")).toBeUndefined();
    store.upsertSurvey(survey({ finishedAt: "2026-12-17T19:00:00.500Z" }));
    store.upsertSurvey(survey({ commit: otherCommit, finishedAt: "2026-12-17T19:00:00Z" }));
    store.upsertSurvey(survey({ repo: "owner/b", finishedAt: "2026-12-17T20:00:00Z" }));
    expect(store.latestSurvey("owner/a")?.commit).toBe(commit);
  });
});

describe("events", () => {
  it("stores each id once and reads by shift or by sequence", () => {
    expect(store.appendEvent(event("e1"))).toBe(true);
    expect(store.appendEvent(event("e1"))).toBe(false);
    store.appendEvent(event("e2", "s2"));
    store.appendEvent(event("e3"));

    expect(store.events("s1")).toEqual([event("e1"), event("e3")]);
    expect(store.eventShiftIds()).toEqual(["s1", "s2"]);

    const [first, ...rest] = store.eventsAfter(0, 10);
    expect(first?.event).toEqual(event("e1"));
    expect(rest.map((row) => row.event.id)).toEqual(["e2", "e3"]);
    expect(store.eventsAfter(first?.seq ?? 0, 1)).toEqual(rest.slice(0, 1));
    expect(store.eventsAfter(rest[1]?.seq ?? 0, 10)).toEqual([]);
  });
});

describe("the story of one finding", () => {
  it("is every event that names it or its unit, in that repository, oldest first", () => {
    const about = (id: string, ref: string, repo = "owner/a") => store.appendEvent({ ...event(id), ref, repo });
    about("e1", "finding");
    about("e2", "other");
    about("e3", "unit");
    about("e4", "finding", "owner/b");
    store.appendEvent(event("e5"));
    expect(store.eventsAbout("owner/a", ["finding", "unit"]).map(({ id }) => id)).toEqual(["e1", "e3"]);
  });

  it("has a newest number, which is 0 without events", () => {
    expect(store.lastSeq()).toBe(0);
    store.appendEvent(event("e1"));
    store.appendEvent(event("e2"));
    expect(store.lastSeq()).toBe(store.eventsAfter(0, 10).at(-1)?.seq);
  });
});

describe("looking up events", () => {
  const step = (id: string, kind: string, extra: Partial<ActivityEvent> = {}) => ({ ...event(id), kind, ...extra });

  it("finds one by its id", () => {
    store.appendEvent(event("e1"));
    expect(store.event("e1")).toEqual(event("e1"));
    expect(store.event("e2")).toBeUndefined();
  });

  it("finds the newest of some kinds, for one repository or thread", () => {
    store.appendEvent(step("e1", "a", { repo: "owner/a", threadId: "t1" }));
    store.appendEvent(step("e2", "b", { repo: "owner/b", threadId: "t1" }));
    store.appendEvent(step("e3", "c"));
    expect(store.lastEvent(["a", "b"])?.event.id).toBe("e2");
    expect(store.lastEvent(["a", "b"], { repo: "owner/a" })).toMatchObject({ seq: 1, event: { id: "e1" } });
    expect(store.lastEvent(["a"], { threadId: "t1" })?.event.id).toBe("e1");
    expect(store.lastEvent(["a"], { threadId: "t2" })).toBeUndefined();
  });
});

describe("heads", () => {
  it("remembers the newest commit of each repository and when it was seen", () => {
    expect(store.head("owner/a")).toBeUndefined();
    store.setHead("owner/a", commit, time);
    store.setHead("owner/a", "f".repeat(40), later);
    expect(store.head("owner/a")).toEqual({ commit: "f".repeat(40), checkedAt: later });
    expect(store.head("owner/b")).toBeUndefined();
    expect(() => store.setHead("owner/a", "main", later)).toThrow();
  });
});

describe("a transaction", () => {
  it("keeps all of its writes or none, so a command is never taken without its effect", () => {
    store.enqueueCommand("start", {});
    const work = (fail: boolean) => () => {
      const command = store.takeCommand();
      store.createShift(shift("s1"));
      if (fail) throw new Error("stopped half-way");
      return command?.kind;
    };
    expect(() => store.transaction(work(true))).toThrow("half-way");
    expect(store.shifts()).toEqual([]);
    expect(store.transaction(work(false))).toBe("start");
    expect(store.takeCommand()).toBeUndefined();
    expect(store.shift("s1")).toBeDefined();
  });
});

interface RaceReport {
  result: { applied: boolean; current: string };
  taken: number[];
}

async function nextMessage(child: ChildProcess): Promise<unknown> {
  const [message] = (await once(child, "message", { signal: AbortSignal.timeout(20_000) })) as [unknown];
  return message;
}

describe("several processes at once", () => {
  let children: ChildProcess[];

  async function startChildren(script: string, argsFor: (i: number) => string[]): Promise<void> {
    const path = join(import.meta.dirname, "fixtures", script);
    children = Array.from({ length: 6 }, (_, i) => fork(path, argsFor(i), { execArgv: [] }));
    await Promise.all(children.map(nextMessage));
  }

  async function release(message: string | number): Promise<unknown[]> {
    const replies = Promise.all(children.map(nextMessage));
    for (const child of children) child.send(message);
    return replies;
  }

  afterEach(() => {
    for (const child of children) child.kill("SIGKILL");
  });

  it("can all open the same new store at the same moment", async () => {
    await startChildren("open-child.ts", () => [join(dir, "new"), "40"]);
    const errors = await release(Date.now() + 100);
    expect(errors.flat()).toEqual([]);
  });

  it("apply one decision and lose no command or count", async () => {
    await startChildren("race-child.ts", (i) => [dir, i % 2 ? "approved" : "rejected"]);
    for (let i = 0; i < 60; i++) store.enqueueCommand("stop", {});
    const reports = (await release("go")) as RaceReport[];

    expect(reports.filter(({ result }) => result.applied)).toHaveLength(1);
    expect(new Set(reports.map(({ result }) => result.current))).toEqual(new Set([store.decision("u1")]));
    const taken = reports.flatMap((report) => report.taken);
    expect(taken.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect(store.use("s1", "model")).toBe(150);
  });
});
