import {
  Accepted,
  ApiError,
  EventPage,
  FindingDetail,
  FindingPage,
  Integrations,
  RepoList,
  Report,
  SetupCheck,
  Status,
  UnitDetail,
} from "@dcd/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHIFT, at, patchOf, validationOf } from "../../crew/test/report-helpers.ts";
import { commit, investigated, makeUnit, opinion, repo, survey } from "../../crew/test/workflow-helpers.ts";
import type { ApiServices } from "../src/index.ts";
import { Bench, HOST, other } from "./bench.ts";

let bench: Bench;

beforeEach(() => {
  bench = new Bench();
});

afterEach(() => bench.close());

const endShift = () => bench.store.endShift(SHIFT, at("19:00"));

describe("GET /api/status", () => {
  const crewNow = async () => (await bench.get("/api/status", Status)).crew;

  it("says whether the crew is up, down or was never started", async () => {
    expect(await crewNow()).toBe("never-started");
    bench.beat(45);
    expect(await crewNow()).toBe("up");
    bench.beat(46);
    expect(await crewNow()).toBe("down");
  });

  it("sees at once that the crew was told to stop, and that it is back", async () => {
    bench.beat(1);
    bench.records.note("19:59", "crew.stopped", "The crew was told to stop");
    expect(await crewNow()).toBe("down");
    bench.records.note("19:59", "crew.started", "The crew has started");
    expect(await crewNow()).toBe("up");
  });

  it("names the running step, but none while the crew is down or between steps", async () => {
    bench.beat(1);
    bench.records.step("survey:owner/a@x", "scan", "19:50");
    const { step } = await bench.get("/api/status", Status);
    expect(step).toEqual({
      name: "scan",
      agent: "system",
      repo,
      ref: null,
      message: "Started scan",
      startedAt: at("19:50"),
    });
    bench.beat(60);
    expect((await bench.get("/api/status", Status)).step).toBeNull();
    bench.beat(1);
    bench.records.note("19:55", "step.finished", "Finished scan");
    expect((await bench.get("/api/status", Status)).step).toBeNull();
  });

  it("counts rows, gives use against the caps, and what the crew has yet to take up", async () => {
    const ready = bench.records.unit("high1", "high", { state: "done", outcome: "pr-opened" });
    bench.records.pr(1, ready, { draft: false, gate: "passed" });
    bench.records.pr(2, bench.records.unit("high2", "high"), { gate: "not-analysed" });
    bench.records.unit("low1", "low", { state: "parked-approval" });
    bench.records.finding("used", { status: "kept", confidence: null });
    bench.records.finding("new", { status: "candidate", confidence: null });
    bench.store.countUse(SHIFT, "model");
    bench.store.enqueueCommand("stop", {});

    const status = await bench.get("/api/status", Status);
    expect(status.counts).toEqual({
      findings: 5,
      investigated: 4,
      dead: 3,
      kept: 1,
      needDecision: 1,
      openPrs: 2,
      readyPrs: 1,
    });
    expect(status).toMatchObject({
      fake: false,
      shift: { id: SHIFT },
      use: { model: { used: 1, cap: 400 }, tirion: { used: 0, cap: 40 } },
      waitingCommands: ["stop"],
      lastEvent: bench.store.lastSeq(),
    });
    endShift();
    expect(await bench.get("/api/status", Status)).toMatchObject({ shift: null, latestShift: { id: SHIFT } });
  });
});

describe("GET /api/repos", () => {
  it("lists repos.json with what is known about each repository", async () => {
    bench.store.upsertSurvey(survey());
    bench.store.setHead(repo, commit, at("18:40"));
    const { items } = await bench.get("/api/repos", RepoList);
    expect(items).toEqual([
      {
        ...{ repo, branch: "main", sonarProject: "owner_a", hold: null, openPrs: 0 },
        head: { commit, checkedAt: at("18:40") },
        survey: survey(),
      },
      { repo: other, branch: null, sonarProject: null, hold: null, head: null, survey: null, openPrs: 0 },
    ]);
  });

  it("explains a repos.json that cannot be read, while the other routes work", async () => {
    bench.repos = () => {
      throw new Error("There is no repos.json");
    };
    expect(await bench.get("/api/repos", ApiError, 503)).toEqual({ error: "There is no repos.json" });
    const start = { repos: [repo], hours: 1 };
    endShift();
    expect(await bench.post("/api/shift/start", start, ApiError, 503)).toEqual({ error: "There is no repos.json" });
    await bench.get("/api/status", Status);
  });
});

describe("GET /api/findings", () => {
  it("filters, and says what became of each finding", async () => {
    const unit = bench.records.unit("medium1", "medium", { state: "parked-approval" });
    bench.records.pr(3, unit);
    bench.records.finding("used", { status: "kept", confidence: null, repo: other });
    const all = await bench.get("/api/findings", FindingPage);
    expect(all).toMatchObject({ total: 2, limit: 50, offset: 0 });
    const bySymbol = (name: string) => all.items.find(({ symbol }) => symbol === name);
    expect(bySymbol("medium1")).toMatchObject({
      symbol: "medium1",
      unitKey: unit.key,
      unit: { state: "parked-approval", outcome: null, decision: null, needsDecision: true, pr: { number: 3 } },
    });
    expect(bySymbol("used")).toMatchObject({ unit: null });

    for (const query of ["confidence=medium", "status=dead", `repo=${repo}`, "type=unused-export&confidence=medium"]) {
      const { items } = await bench.get(`/api/findings?${query}`, FindingPage);
      expect(items.map(({ symbol }) => symbol), query).toEqual(["medium1"]);
    }
    expect((await bench.get("/api/findings?type=unused-file", FindingPage)).items).toEqual([]);
  });

  it("finds what waits for a decision, in every shift and repository", async () => {
    const { key } = bench.records.unit("low1", "low", { state: "parked-approval" });
    const decided = bench.records.unit("low2", "low", { state: "parked-approval" });
    bench.store.decide(decided.key, "rejected", at("19:40"));
    bench.records.unit("high1", "high");
    bench.records.finding("used", { status: "kept", confidence: null });

    const { items, total } = await bench.get("/api/findings?needsDecision=true", FindingPage);
    expect(items.map(({ symbol, unitKey }) => [symbol, unitKey])).toEqual([["low1", key]]);
    expect(total).toBe(1);
    expect((await bench.get("/api/findings?needsDecision=false", ApiError, 400)).error).toContain("needsDecision");
  });

  it("gives the list in pages, the newest first", async () => {
    bench.records.finding("a", { updatedAt: at("19:00") });
    bench.records.finding("b", { updatedAt: at("21:00") });
    bench.records.finding("c", { updatedAt: at("20:00") });
    bench.records.finding("d", { updatedAt: at("20:00") });
    const { items, total } = await bench.get("/api/findings?limit=3&offset=1", FindingPage);
    // The same time: the one stored later first.
    expect(items.map(({ symbol }) => symbol)).toEqual(["d", "c", "a"]);
    expect(total).toBe(4);
  });

  it.each(["type=rubbish", "confidence=certain", "limit=0", "limit=201", "offset=-1", "colour=red"])(
    "answers 400 to ?%s, and says which part is wrong",
    async (query) => {
      const { error } = await bench.get(`/api/findings?${query}`, ApiError, 400);
      expect(error).toContain(query.split("=")[0]);
    },
  );
});

describe("GET /api/findings/:key", () => {
  it("gives everything that the Finding Details screen shows", async () => {
    const [row] = investigated(makeUnit("medium"));
    if (!row) throw new Error("No finding");
    const unit = bench.records.unit("medium1", "medium");
    bench.store.upsertFinding({ ...row, unitKey: unit.key });
    const audit = { approved: true, reasons: ["fine"] };
    bench.store.upsertUnit({
      ...{ ...unit, findingKeys: [row.key], state: "parked-approval", audit },
      patch: patchOf(unit),
      validation: validationOf(true),
    });
    bench.records.pr(4, unit);
    bench.records.note("19:00", "verdict", "It is dead", { ref: row.key });
    bench.records.note("19:01", "patch", "Removed it", { ref: unit.key });
    bench.records.note("19:02", "verdict", "Something else", { ref: "other" });

    const detail = await bench.get(`/api/findings/${row.key}?repo=${repo}`, FindingDetail);
    expect(detail.finding).toMatchObject({ opinion, reasons: ["no references"], report: { textMatches: [{ path: "docs/old.md" }] } });
    expect(detail.unit).toMatchObject({ patch: { diff: "-gone" }, validation: { ok: true }, audit });
    expect(detail).toMatchObject({ needsDecision: true, decision: null, pr: { number: 4 } });
    expect(detail.history.map(({ message }) => message)).toEqual(["Started patch", "Finished patch", "It is dead", "Removed it"]);

    bench.store.decide(unit.key, "approved", at("19:30"));
    expect(await bench.get(`/api/findings/${row.key}`, FindingDetail)).toMatchObject({
      needsDecision: false,
      decision: { decision: "approved", decidedAt: at("19:30") },
    });
  });

  it("has no unit, decision or pull request for a finding that was kept", async () => {
    const { key } = bench.records.finding("used", { status: "kept", confidence: null });
    const detail = await bench.get(`/api/findings/${key}`, FindingDetail);
    expect(detail).toMatchObject({ unit: null, decision: null, needsDecision: false, pr: null });
  });

  it("answers 409 with the candidates if several repositories have the key", async () => {
    const { key, path, symbol } = bench.records.finding("twice");
    bench.records.finding("twice", { repo: other });
    const { error, candidates } = await bench.get(`/api/findings/${key}`, ApiError, 409);
    expect(error).toContain("?repo=");
    expect(candidates).toEqual([repo, other].map((each) => ({ repo: each, path, symbol })));
    const detail = await bench.get(`/api/findings/${key}?repo=${encodeURIComponent(other)}`, FindingDetail);
    expect(detail.finding.repo).toBe(other);
  });

  it("answers 404 for a key that nothing has, also in that repository", async () => {
    const { key } = bench.records.finding("one");
    for (const url of ["/api/findings/nothing", `/api/findings/${key}?repo=${other}`]) {
      expect((await bench.get(url, ApiError, 404)).error).toContain("no finding");
    }
  });
});

describe("GET /api/units/:key", () => {
  it("gives the unit with its findings and its history", async () => {
    const unit = bench.records.unit("low1", "low", { state: "parked-approval" });
    const detail = await bench.get(`/api/units/${unit.key}`, UnitDetail);
    expect(detail).toMatchObject({ unit: { key: unit.key }, findings: [{ symbol: "low1" }], needsDecision: true });
    expect(detail.history).toHaveLength(4);
    expect((await bench.get("/api/units/nothing", ApiError, 404)).error).toContain("no change");
  });
});

describe("GET /api/events", () => {
  it("gives stored events after a number, in pages", async () => {
    for (const text of ["a", "b", "c"]) bench.records.note("19:00", "note", text);
    const first = await bench.get("/api/events?limit=2", EventPage);
    expect(first.items.map(({ event }) => event.message)).toEqual(["a", "b"]);
    expect(first.last).toBe(bench.store.lastSeq());
    const second = await bench.get(`/api/events?after=${first.next}`, EventPage);
    expect(second.items.map(({ event }) => event.message)).toEqual(["c"]);
    expect(await bench.get(`/api/events?after=${second.next}`, EventPage)).toMatchObject({ items: [], next: second.next });
    expect((await bench.get("/api/events?after=x", ApiError, 400)).error).toContain("after");
  });
});

describe("GET /api/shifts/:id/report", () => {
  it("gives the report of that shift, and 404 for another", async () => {
    bench.records.unit("low1", "low", { state: "parked-approval" });
    const report = await bench.get(`/api/shifts/${SHIFT}/report`, Report);
    expect(report).toMatchObject({ shiftId: SHIFT, decisions: [{ symbols: ["low1"] }] });
    expect((await bench.get("/api/shifts/nothing/report", ApiError, 404)).error).toContain("no shift");
  });
});

describe("POST /api/shift/start", () => {
  const start = { repos: [repo, repo], hours: 1.5 };

  beforeEach(endShift);

  it("stores a command for the crew", async () => {
    bench.beat(1);
    const { message } = await bench.post("/api/shift/start", start, Accepted, 202);
    expect(message).toContain("begins within seconds");
    expect(bench.store.commands()).toMatchObject([{ kind: "start", payload: { repos: [repo], hours: 1.5 } }]);
  });

  it("stores it for a crew that is down too, and says when the shift begins", async () => {
    const { message } = await bench.post("/api/shift/start", start, Accepted, 202);
    expect(message).toContain("begins when the crew starts");
    expect(message).toContain("npm run crew");
    expect(bench.store.commands()).toHaveLength(1);
    expect((await bench.post("/api/shift/start", start, ApiError, 409)).error).toContain("already waits");
    expect(bench.store.commands()).toHaveLength(1);
  });

  it("answers 409 while a shift runs, but not for one whose time is over", async () => {
    bench.store.createShift({ id: "s2", repos: [repo], startedAt: at("19:00"), endsAt: at("20:01") });
    expect((await bench.post("/api/shift/start", start, ApiError, 409)).error).toContain("already running");
    expect(bench.store.commands()).toEqual([]);
    bench.store.endShift("s2", at("19:30"));
    bench.store.createShift({ id: "s3", repos: [repo], startedAt: at("19:00"), endsAt: at("19:59") });
    await bench.post("/api/shift/start", start, Accepted, 202);
  });

  it.each([
    [{ ...start, repos: [repo, "owner/unlisted"] }, "owner/unlisted is not listed in repos.json"],
    [{ ...start, repos: [] }, "repos"],
    [{ ...start, hours: 0 }, "hours"],
    [{ ...start, hours: 12.1 }, "hours"],
    [{ ...start, hours: "7" }, "hours"],
    [{ repos: [repo] }, "hours"],
    [{ ...start, also: 1 }, "also"],
    ["not json", "JSON"],
    ["", "cannot be empty"],
  ])("answers 400 to %j, says why, and stores nothing", async (body, text) => {
    expect((await bench.post("/api/shift/start", body, ApiError, 400)).error).toContain(text);
    expect(bench.store.commands()).toEqual([]);
  });

  it("answers 400 to a repository on hold, gives the reason, and stores nothing", async () => {
    bench.repos = () => [{ repo, hold: "its history is not trusted" }, { repo: other }];
    const { error } = await bench.post("/api/shift/start", start, ApiError, 400);
    expect(error).toBe(`${repo} is on hold: its history is not trusted`);
    expect(bench.store.commands()).toEqual([]);
    const { items } = await bench.get("/api/repos", RepoList);
    expect(items.map(({ hold }) => hold)).toEqual(["its history is not trusted", null]);
  });

  it("takes the longest shift that is allowed", async () => {
    await bench.post("/api/shift/start", { ...start, hours: 12 }, Accepted, 202);
    expect(bench.store.commands()).toMatchObject([{ payload: { hours: 12 } }]);
  });
});

describe("POST /api/shift/stop", () => {
  it("stores one command, however often it is asked", async () => {
    bench.beat(1);
    const first = await bench.post("/api/shift/stop", {}, Accepted, 202);
    expect(first.message).toContain("current step");
    expect(await bench.post("/api/shift/stop", {}, Accepted, 202)).toEqual(first);
    expect(bench.store.commands().map(({ kind }) => kind)).toEqual(["stop"]);
  });

  it("says that a crew that is down stops the shift when it starts", async () => {
    expect((await bench.post("/api/shift/stop", {}, Accepted, 202)).message).toContain("when the crew starts");
  });

  it("answers 409 without a shift, and also stops a start that still waits", async () => {
    endShift();
    expect((await bench.post("/api/shift/stop", {}, ApiError, 409)).error).toContain("No shift is running");
    await bench.post("/api/shift/start", { repos: [repo], hours: 1 }, Accepted, 202);
    await bench.post("/api/shift/stop", {}, Accepted, 202);
    expect(bench.store.commands().map(({ kind }) => kind)).toEqual(["start", "stop"]);
  });
});

describe("POST /api/units/:key/decision", () => {
  it("stores the first decision, and tells the second who was first", async () => {
    const { key } = bench.records.unit("medium1", "medium", { state: "parked-approval" });
    const url = `/api/units/${key}/decision`;
    expect((await bench.post(url, { decision: "approved" }, Accepted)).message).toContain("approved");
    expect(bench.store.decision(key)).toBe("approved");
    expect(bench.store.decidedAt(key)).toBe("2026-12-17T20:00:00.000Z");
    for (const decision of ["rejected", "approved"]) {
      const second = await bench.post(url, { decision }, ApiError, 409);
      expect(second.current).toBe("approved");
      expect(second.error).toContain("already approved");
    }
    expect(bench.store.decision(key)).toBe("approved");
  });

  it("refuses a change that does not wait, one that does not exist, and a decision that is none", async () => {
    const { key } = bench.records.unit("high1", "high");
    const url = `/api/units/${key}/decision`;
    expect((await bench.post(url, { decision: "approved" }, ApiError, 409)).error).toContain("does not wait");
    expect((await bench.post("/api/units/x/decision", { decision: "approved" }, ApiError, 404)).error).toContain("no change");
    expect((await bench.post(url, { decision: "maybe" }, ApiError, 400)).error).toContain("decision");
    expect(bench.store.decision(key)).toBeUndefined();
  });
});

describe("the setup check and the integrations", () => {
  const services = (overrides: Partial<ApiServices> = {}): ApiServices => ({
    checkSetup: () => Promise.resolve([{ ok: true, text: "git: git version 2.47" }, { ok: false, text: "GITHUB_TOKEN is not set" }]),
    integrations: () =>
      Promise.resolve({
        voice: { on: true, service: "localhost:8880", problem: null },
        discord: { on: false, problem: null, channel: null, channelProblem: null },
      }),
    voiceNote: (id) => Promise.resolve(`runs/${id}/report.mp3`),
    speak: () => Promise.resolve(new Uint8Array([82, 73, 70, 70])),
    postToDiscord: () => Promise.resolve(["report.md", "report.mp3"]),
    ...overrides,
  });

  it("answers 503 when the API was started without them", async () => {
    expect((await bench.get("/api/setup", ApiError, 503)).error).toContain("without the setup check");
    expect((await bench.get("/api/integrations", ApiError, 503)).error).toContain("without the setup check");
  });

  it("gives every line of the setup check, and what is set up", async () => {
    await bench.close();
    bench = new Bench({ services: services() });
    const check = await bench.get("/api/setup", SetupCheck);
    expect(check.items.map(({ ok }) => ok)).toEqual([true, false]);
    expect((await bench.get("/api/integrations", Integrations)).voice.service).toBe("localhost:8880");
  });

  it("makes the voice note and posts to Discord for a shift that exists, and 404 for another", async () => {
    await bench.close();
    bench = new Bench({ services: services() });
    expect((await bench.post(`/api/shifts/${SHIFT}/voice-note`, {}, Accepted)).message).toContain(`runs/${SHIFT}/report.mp3`);
    expect((await bench.post(`/api/shifts/${SHIFT}/discord`, {}, Accepted)).message).toContain("report.md and report.mp3");
    expect((await bench.post("/api/shifts/nothing/discord", {}, ApiError, 404)).error).toContain("no shift");
  });

  it("reads a sentence of a shift's report aloud as a WAV, says why it cannot, and 404 for another shift", async () => {
    await bench.close();
    const asked: [string, number][] = [];
    bench = new Bench({ services: services({ speak: (id, line) => (asked.push([id, line]), Promise.resolve(new Uint8Array([82, 73, 70, 70]))) }) });
    const sound = await bench.api.inject({ url: `/api/shifts/${SHIFT}/voice?line=2`, headers: { host: HOST } });
    expect(sound.statusCode).toBe(200);
    expect(sound.headers["content-type"]).toBe("audio/wav");
    expect(sound.body).toBe("RIFF");
    expect(asked).toEqual([[SHIFT, 2]]);
    expect((await bench.get("/api/shifts/nothing/voice?line=0", ApiError, 404)).error).toContain("no shift");
    for (const query of ["", "?line=-1", "?line=1.5", "?line=one"]) await bench.get(`/api/shifts/${SHIFT}/voice${query}`, ApiError, 400);
    await bench.close();
    bench = new Bench({ services: services({ speak: () => Promise.reject(new Error("The voice is off. Set VOICE_URL")) }) });
    expect((await bench.get(`/api/shifts/${SHIFT}/voice?line=0`, ApiError, 502)).error).toContain("The voice is off");
  });

  it("tells why the speech service or Discord failed, as a 502", async () => {
    await bench.close();
    bench = new Bench({ services: services({ postToDiscord: () => Promise.reject(new Error("Discord is off. Set DISCORD_WEBHOOK_URL")) }) });
    expect((await bench.post(`/api/shifts/${SHIFT}/discord`, {}, ApiError, 502)).error).toContain("Discord is off");
  });
});
