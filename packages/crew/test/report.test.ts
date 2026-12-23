import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildReport, readConfig, renderMarkdown, threadId } from "../src/index.ts";
import { Records, at, patchOf, validationOf } from "./report-helpers.ts";
import { commit, later, repo } from "./workflow-helpers.ts";

const MINUTE_MS = 60_000;

let night: Records;

beforeEach(() => {
  night = new Records();
});

afterEach(() => night.close());

describe("how the night went", () => {
  const surveying = threadId("survey", repo, commit);

  it("takes downtime out of the running time, and counts only time inside steps as busy", () => {
    night.step(surveying, "baseline", "18:30", "19:30");
    night.step(surveying, "scan", "19:30");
    night.resumed("19:48", 3 * MINUTE_MS);
    night.step(surveying, "scan", "19:48", "20:00", 2);
    night.note("21:00", "crew.gap", "The crew stood still for 10 min 0 s (gapMs 600000)");
    night.store.endShift(night.shiftId, at("22:00"));

    const { night: went } = night.report();
    expect(went).toMatchObject({
      startedAt: at("18:30"),
      until: at("22:00"),
      endedAt: at("22:00"),
      downMs: 13 * MINUTE_MS,
      runningMs: 197 * MINUTE_MS,
      busyMs: (60 + 15 + 12) * MINUTE_MS,
      idleMs: (197 - 87) * MINUTE_MS,
      longestStretchMs: 75 * MINUTE_MS,
    });
    expect(went.interruptions).toEqual([
      { cause: "killed", from: at("19:45"), to: at("19:48"), ms: 3 * MINUTE_MS, resumedAt: { step: "scan", repo } },
      { cause: "slept", from: at("20:50"), to: at("21:00"), ms: 10 * MINUTE_MS, resumedAt: null },
    ]);
  });

  it("tells a stop from a kill, and names the step that a sleep fell into", () => {
    night.note("19:00", "crew.stopped", "The crew was told to stop");
    night.resumed("19:10", 10 * MINUTE_MS);
    night.step(surveying, "baseline", "19:20");
    night.note("20:00", "crew.gap", "The crew stood still for 5 min 0 s (gapMs 300000)");
    night.note("21:00", "step.finished", "Finished baseline");
    night.store.endShift(night.shiftId, at("22:00"));
    const { interruptions, busyMs } = night.report().night;
    expect(interruptions.map(({ cause, resumedAt }) => [cause, resumedAt?.step])).toEqual([
      ["stopped", "baseline"],
      ["slept", "baseline"],
    ]);
    expect(busyMs).toBe(95 * MINUTE_MS);
  });

  it("does not name a step that began long after the crew came back to nothing", () => {
    night.resumed("19:10", MINUTE_MS);
    night.note("19:11", "idle", "Nothing to do");
    night.step(surveying, "baseline", "20:00", "20:10");
    expect(night.report().night.interruptions[0]?.resumedAt).toBeNull();
  });

  it("leaves out what happened after the shift", () => {
    night.step(surveying, "baseline", "18:30", "19:00");
    night.store.endShift(night.shiftId, at("19:30"));
    night.step(surveying, "scan", "20:00", "21:00");
    night.note("21:30", "crew.gap", "The crew stood still for 10 min 0 s (gapMs 600000)");
    expect(night.report().night).toMatchObject({ runningMs: 60 * MINUTE_MS, busyMs: 30 * MINUTE_MS, interruptions: [] });
  });

  it("covers a shift that still runs up to the last sign of life", () => {
    night.step(surveying, "baseline", "18:30");
    night.store.heartbeat(at("19:15"));
    const report = night.report();
    expect(report.night).toMatchObject({ endedAt: null, until: at("19:15"), busyMs: 45 * MINUTE_MS });
    expect(renderMarkdown(report)).toContain("still under way");
  });

  it("ends a step that could not be run when the crew wrote that down", () => {
    night.step(surveying, "baseline", "18:30");
    night.note("18:40", "job.failed", "The survey job failed", { threadId: surveying });
    night.store.endShift(night.shiftId, at("19:30"));
    expect(night.report().night.busyMs).toBe(10 * MINUTE_MS);
  });

  it("counts model and Tirion use, tested patches and failed looks", () => {
    night.store.countUse(night.shiftId, "model");
    night.store.countUse(night.shiftId, "model");
    night.store.countUse("another-shift", "tirion");
    night.unit("one", "high", { validation: validationOf(true) });
    night.unit("two", "high", { validation: validationOf(false), state: "done", outcome: "validation-failed" });
    night.unit("three", "high");
    night.note("19:00", "check.failed", "Could not check the newest commit");
    const { night: went } = night.report({ maxModelCalls: 5, maxTirionRuns: 6 });
    expect(went).toMatchObject({
      use: { model: { used: 2, cap: 5 }, tirion: { used: 0, cap: 6 } },
      patches: { tested: 2, passed: 1, failed: 1 },
      failedLooks: 1,
    });
  });
});

describe("what was found", () => {
  it("lists what a person must decide, and drops it once somebody has", () => {
    const tried = night.unit("medium1", "medium", { state: "parked-approval", validation: validationOf(true) });
    night.store.upsertUnit({ ...tried, patch: patchOf(tried) });
    const untried = night.unit("low1", "low", { state: "parked-approval" });
    expect(night.report().decisions).toMatchObject([
      { unitKey: tried.key, symbols: ["medium1"], patch: { added: 1, removed: 14, checksOk: true } },
      { unitKey: untried.key, symbols: ["low1"], patch: null, reasons: ["nothing uses it"] },
    ]);
    const text = renderMarkdown(night.report());
    expect(text).toContain(`npm run crew -- --approve ${tried.key}`);
    expect(text).toContain(`npm run crew -- --reject ${untried.key}`);

    night.store.decide(tried.key, "approved", at("07:00"));
    const { decisions, waiting } = night.report();
    expect(decisions.map(({ unitKey }) => unitKey)).toEqual([untried.key]);
    expect(waiting.units).toMatchObject([{ unitKey: tried.key, decision: "approved" }]);
  });

  it.each([
    ["passed", false, "SonarQube passed"],
    ["failed", true, "SonarQube failed"],
    ["pending", true, "no SonarQube result yet"],
    ["not-analysed", true, "SonarQube did not analyse it"],
  ] as const)("says what a %s gate means, and only a passed one reads as passed", (gate, draft, words) => {
    const unit = night.unit("high1", "high", { state: "done", outcome: "pr-opened" });
    night.pr(7, unit, { gate, draft });
    const report = night.report();
    expect(report.pullRequests).toMatchObject([{ number: 7, gate, draft, symbols: ["high1"] }]);
    expect(report.counts.readyPrs).toBe(gate === "passed" ? 1 : 0);
    const text = renderMarkdown(report);
    expect(text).toContain(words);
    expect(/passed|ready for review/.test(text.replace("0 pull requests are ready for review", ""))).toBe(gate === "passed");
  });

  it.each(["closed", "merged"] as const)("says that a pull request was %s, and does not call it ready", (state) => {
    night.pr(7, night.unit("high1", "high", { state: "done" }), { state, gate: "passed", draft: false });
    expect(night.report().counts.readyPrs).toBe(0);
    expect(renderMarkdown(night.report())).toContain(`#7 \`src/high1.ts\` (owner/a): ${state}`);
  });

  it("lists what was kept by evidence, by a later look and by a person, with reasons", () => {
    night.finding("used", { status: "kept", confidence: null, reasons: ["It is used in src/b.ts:1"] });
    night.unit("moved", "high", { state: "done", outcome: "kept", reason: "Main moved, and it is used now" });
    night.unit("wanted", "medium", { state: "done", outcome: "rejected", reason: "A person rejected this change" });
    const { kept, counts } = night.report();
    expect(kept.map(({ symbol, by, reasons }) => [symbol, by, ...reasons])).toEqual([
      ["used", "evidence", "It is used in src/b.ts:1"],
      ["moved", "evidence", "Main moved, and it is used now"],
      ["wanted", "person", "A person rejected this change"],
    ]);
    expect(counts).toEqual({ found: 3, kept: 3, dead: 0, replaced: 0, readyPrs: 0 });
  });

  it("lists failures, blocked work and repositories that were only reported on", () => {
    night.store.upsertSurvey({
      ...{ repo, commit, hasTests: true, candidates: 1, finishedAt: at("18:31"), reportOnly: true },
      baseline: [{ name: "types", status: "fail", ms: 1, tail: "" }],
    });
    night.step(threadId("survey", repo, commit), "record", "18:30", "18:31");
    night.unit("broke", "high", { state: "done", outcome: "validation-failed", reason: "Failing now: tests" });
    night.unit("stuck", "high", { state: "parked-blocked", reason: "GitHub did not answer" });
    night.finding("unclear", { status: "candidate", confidence: null, reasons: ["error: no disk"] });
    const asked = night.finding("asked", { status: "candidate", confidence: null, reasons: [] });
    const thread = threadId("investigate", repo, commit, asked.key);
    night.note("19:00", "step.parked", "Paused opinion for asked: the model did not answer", { threadId: thread });

    const { failures } = night.report();
    expect(failures.map(({ problem, path, reason }) => [problem, path, reason])).toEqual([
      ["report-only", null, "These checks already fail without any change: types"],
      ["validation-failed", "src/broke.ts", "Failing now: tests"],
      ["blocked", "src/stuck.ts", "GitHub did not answer"],
      ["error", "src/unclear.ts", "error: no disk"],
      ["blocked", "src/asked.ts", "Paused opinion for asked: the model did not answer"],
    ]);
  });

  it("lists a survey that failed, or that waits because something did not answer", () => {
    const failed = threadId("survey", repo, commit);
    night.step(failed, "baseline", "18:30");
    night.note("18:40", "job.failed", "The survey job failed: no disk", { threadId: failed });
    night.note("18:50", "step.parked", "Paused scan: no network", { threadId: threadId("survey", repo, later) });
    expect(night.report().failures).toMatchObject([
      { problem: "error", path: null, reason: "The survey job failed: no disk" },
      { problem: "blocked", path: null, reason: "Paused scan: no network" },
    ]);
  });

  it("says what waits, and for what", () => {
    night.pr(1, night.unit("high1", "high", { state: "done", outcome: "pr-opened" }));
    const capped = night.unit("high2", "high", { reason: "Waits until a pull request is closed or merged" });
    const unpaid = night.unit("high3", "high", { state: "parked-blocked", reason: "Waits for the next shift, because ..." });
    night.finding("later", { status: "candidate", confidence: null, reasons: [] });
    night.store.countUse(night.shiftId, "tirion");
    const { waiting, failures } = night.report({ maxOpenPrs: 1, maxTirionRuns: 1 });
    expect(failures).toEqual([]);
    expect(waiting).toMatchObject({
      units: [{ unitKey: capped.key }, { unitKey: unpaid.key }],
      fullRepos: [{ repo, open: 1, cap: 1 }],
      budget: ["tirion"],
      findings: 1,
      repos: [repo],
    });
    const text = renderMarkdown(night.report({ maxOpenPrs: 1, maxTirionRuns: 1 }));
    for (const part of ["1 open pull request", "1 Tirion run", "1 finding"]) expect(text).toContain(part);
  });

  it("counts only this shift's findings, and says how many were looked at again since", () => {
    night.finding("mine");
    const stale = night.finding("stale");
    night.store.upsertFinding({ ...stale, commit: later });
    night.store.upsertFinding({ ...stale, key: "0".repeat(12), commit: later });
    expect(night.report().counts).toMatchObject({ found: 1, dead: 1, replaced: 1 });
  });

  it("knows no shift with another name", () => {
    const options = { config: readConfig({}), now: new Date(at("08:00")) };
    expect(() => buildReport(night.store, "nothing", options)).toThrow("No shift nothing");
  });
});

describe("the Markdown", () => {
  it("leaves out empty sections, and puts what was stopped first", () => {
    expect(renderMarkdown(night.report()).match(/^#+ .+$/gm)).toEqual(["# Morning report", "## Waiting", "## The night"]);
    night.unit("low1", "low", { state: "parked-approval" });
    night.unit("broke", "high", { state: "done", outcome: "validation-failed", reason: "A test broke." });
    const text = renderMarkdown(night.report());
    expect(text.match(/^#+ .+$/gm)).toEqual(["# Morning report", "## Stopped for safety: 1", "## Needs your decision: 1", "## Waiting", "## The night"]);
    expect(text).toContain("Flagged 2 · In use 0 · May be unused 2 · Needs you 1 · PRs ready 0");
    expect(text).toContain("**1 change is waiting for your decision.**");
  });

  it("says plainly that nothing was found, or that nothing was looked at", () => {
    expect(renderMarkdown(night.report())).toContain("No repository was surveyed in this shift, and no finding was investigated.");
    night.surveyed(0);
    expect(renderMarkdown(night.report())).toContain("The crew found no code that may be dead.");
  });

  it("gives the times, the interruptions and what busy means", () => {
    night.step(threadId("survey", repo, commit), "scan", "18:30");
    night.resumed("19:48", 166_000);
    night.step(threadId("survey", repo, commit), "scan", "19:48", "20:00", 2);
    night.store.endShift(night.shiftId, at("01:30"));
    const text = renderMarkdown(night.report());
    expect(text).toContain("17 Dec 2026, 18:30 UTC");
    expect(text).toContain("18 Dec 2026, 01:30 UTC");
    expect(text).toContain("19:45:14 to 19:48:00 UTC, 2 min 46 s");
    expect(text).toContain("went on at scan");
    expect(text).toMatch(/busy \S+ .*\(inside steps, waits included\)/);
    expect(text).toMatch(/Longest stretch without an interruption: 5 h 42 min/);
  });

  it("says in its title that a run with fakes is not real, and gives commands that work on it", () => {
    const fake = new Records("fake-2026-1");
    const { key } = fake.unit("low1", "low", { state: "parked-approval" });
    const report = fake.report();
    fake.close();
    expect(report.fake).toBe(true);
    expect(renderMarkdown(report)).toMatch(/^# FAKE morning report: nothing here is real\n/);
    expect(renderMarkdown(report)).toContain(`npm run crew -- --fakes --approve ${key}`);
  });

  it("does not let text from a repository or a model become Markdown, or control a terminal", () => {
    const attack = "x` ``\n\n# Injected\n- [link](https://evil.example) <img src=x> **bold** \u001b[31m\u202E |";
    const unit = night.unit("medium1", "medium", { state: "parked-approval" });
    const row = night.store.findings({ key: unit.findingKeys[0] ?? "" })[0];
    if (!row) throw new Error("The finding is missing");
    night.store.upsertFinding({ ...row, symbol: attack, reasons: [attack] });
    night.store.upsertUnit({ ...unit, path: attack });
    night.finding("used", { status: "kept", confidence: null, path: attack, symbol: attack, reasons: [attack] });
    night.unit("broke", "high", { state: "done", outcome: "validation-failed", path: attack, reason: attack });

    const text = renderMarkdown(night.report());
    expect(text).not.toMatch(/[^\n\P{Cc}]|\p{Cf}/u);
    expect(text.match(/^#+ .+$/gm)).toEqual([
      "# Morning report",
      "## Stopped for safety: 1",
      "## Needs your decision: 1",
      "## Waiting",
      "## Kept: 1",
      "## The night",
    ]);
    const outside = text.replaceAll(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, "");
    expect(outside).not.toMatch(/Injected|evil|<img|\*\*bold/);
    expect(text).toContain("Injected");
  });

  it("shortens long lists and long texts, and says so", () => {
    for (let i = 0; i < 45; i++) night.finding(`used${i}`, { status: "kept", confidence: null, reasons: ["y".repeat(900)] });
    const text = renderMarkdown(night.report());
    expect(text).toContain("## Kept: 45");
    expect(text).toContain("And 5 more.");
    expect(text).not.toContain("y".repeat(400));
  });
});
