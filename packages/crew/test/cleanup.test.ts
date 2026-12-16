import type { Confidence, Outcome } from "@dcd/contracts";
import { type FakeWorld, InfraError } from "@dcd/integrations";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupWorkflow } from "../src/index.ts";
import {
  type Crew,
  type CrewOptions,
  approval,
  candidate,
  check,
  commit,
  finding,
  investigated,
  later,
  makeUnit,
  openCrew,
  repo,
  survey,
  time,
} from "./workflow-helpers.ts";

const ref = { path: "src/b.ts", line: 1, text: "foo()" };
const REVIEW = ["patch", "validate", "audit", "check_audit"];
const FRESH = ["freshness", "repatch", "revalidate"];
const PUBLISH = ["open_pr", "confirm_gate", "record"];

let crew: Crew;
let unit: ReturnType<typeof makeUnit>;

afterEach(() => crew.close());

/** A surveyed repository with one investigated unit of this confidence. */
async function start(confidence: Confidence, options: CrewOptions = {}): Promise<void> {
  crew = await openCrew(options);
  unit = makeUnit(confidence);
  crew.store.upsertSurvey(survey());
  for (const row of investigated(unit)) crew.store.upsertFinding(row);
}

const go = (wake = false) => crew.run(cleanupWorkflow(crew.deps, unit.confidence), unit, wake);
const row = () => crew.store.unit(unit.key);
const pr = () => crew.store.pr(repo, 1);
const called = (name: string) => crew.fakes.calls(name).length;

function decide(decision: "approved" | "rejected"): void {
  crew.store.decide(unit.key, decision, time);
}

function expectNoPr(outcome: Outcome, reason: RegExp): void {
  expect(row()).toMatchObject({ state: "done", outcome });
  expect(row()?.reason).toMatch(reason);
  expect(called("openPr")).toBe(0);
  expect(crew.store.prs()).toEqual([]);
}

describe("a high unit", () => {
  it("ends with one pull request, ready once its gate passed", async () => {
    await start("high");
    expect(await go()).toBe("finished");
    expect(crew.steps()).toEqual([...REVIEW, ...FRESH, ...PUBLISH]);
    expect([called("patch"), called("validate"), called("references")]).toEqual([1, 1, 0]);
    expect(crew.fakes.prs()).toMatchObject([{ number: 1, draft: false }]);
    expect(pr()).toMatchObject({ unitKey: unit.key, state: "open", draft: false, gate: "passed" });
    expect(row()).toMatchObject({
      commit,
      findingKeys: [candidate("foo").key],
      state: "done",
      outcome: "pr-opened",
      patch: { baseCommit: commit },
      validation: { ok: true },
      audit: approval,
    });
  });

  it("puts the evidence in the pull request, and shows it to the auditor as marked data", async () => {
    await start("high");
    await go();
    expect(crew.fakes.prs()[0]?.body).toContain("docs/old.md:7");
    const prompt = crew.auditor.requests[0]?.messages.at(-1)?.content as string;
    const [before = "", data] = prompt.split(/^BEGIN UNTRUSTED DATA.*$/m);
    expect(before).not.toContain("foo");
    expect(data).toContain("-export const foo = 1;");
    expect(data).toContain("docs/old.md");
  });

  it.each(["failed", "not-analysed"] as const)("keeps a draft when the gate is %s", async (gate) => {
    await start("high", { world: { gates: ["pending", gate] } });
    expect(await go()).toBe("finished");
    expect(called("markReady")).toBe(0);
    expect(crew.fakes.calls("delay")).toMatchObject([{ args: ["30000"] }]);
    expect(crew.fakes.prs()).toMatchObject([{ draft: true }]);
    expect(pr()).toMatchObject({ state: "open", draft: true, gate });
    expect(row()?.outcome).toBe("pr-opened");
  });

  it("waits 20 minutes for the gate, parks, and looks again once woken", async () => {
    const pending = Array.from({ length: 41 }, () => "pending" as const);
    await start("high", { world: { gates: [...pending, "passed"] } });
    expect(await go()).toBe("parked-blocked");
    expect(called("gate")).toBe(41);
    expect(crew.fakes.calls("delay").every(({ args }) => args[0] === "30000")).toBe(true);
    expect(crew.fakes.now().getTime() - Date.parse(time)).toBe(20 * 60_000);
    expect(row()?.state).toBe("parked-blocked");
    expect(pr()).toMatchObject({ draft: true, gate: "pending" });

    expect(await go(true)).toBe("finished");
    expect(called("openPr")).toBe(1);
    expect(pr()).toMatchObject({ draft: false, gate: "passed" });
  });

  it("stops waiting for the gate once the crew is stopping, and looks again when woken", async () => {
    await start("high", { world: { gates: ["pending", "passed"] } });
    crew.deps.isStopping = () => true;
    expect(await go()).toBe("parked-blocked");
    expect(called("gate")).toBe(1);
    crew.deps.isStopping = () => false;
    expect(await go(true)).toBe("finished");
    expect(pr()).toMatchObject({ draft: false, gate: "passed" });
  });

  it("counts each attempt to use Tirion and the model", async () => {
    await start("high");
    const uses: string[] = [];
    crew.deps.onUse = (kind) => uses.push(kind);
    crew.fakes.fail("patch");
    await go();
    expect(uses).toEqual(["tirion", "tirion", "model"]);
  });

  it("leaves a draft with a pending gate when there is no result after a wake either", async () => {
    await start("high", { world: { gates: ["pending"] } });
    await go();
    expect(await go(true)).toBe("finished");
    expect(pr()).toMatchObject({ draft: true, gate: "pending" });
    expect(row()).toMatchObject({ outcome: "pr-opened" });
  });

  it.each(["closed", "merged"] as const)("stops at a pull request that is already %s", async (prState) => {
    await start("high", { world: { prState } });
    expect(await go()).toBe("finished");
    expect(crew.steps()).toEqual([...REVIEW, ...FRESH, "open_pr", "record"]);
    expect(called("gate") + called("markReady")).toBe(0);
    expect(pr()).toMatchObject({ state: prState, draft: true });
    expect(row()).toMatchObject({ outcome: "pr-opened" });
    const hash = await crew.fakes.codeHash(repo, commit, candidate("foo"));
    expect(crew.store.isSuppressed(repo, candidate("foo").key, hash)).toBe(prState === "closed");
  });

  it("gets no pull request when validation fails", async () => {
    await start("high", { world: { after: [check("types", "pass"), check("tests", "fail", 3)] } });
    expect(await go()).toBe("finished");
    expectNoPr("validation-failed", /tests/);
    expect(row()?.validation?.ok).toBe(false);
    expect(crew.steps()).toEqual(["patch", "validate", "record"]);
  });

  it.each([
    ["refuses", JSON.stringify({ approved: false, reasons: ["removes more", "unsure"] }), /removes more; unsure/],
    ["gives no valid answer", "Approved!", /not valid/],
    ["adds prose to an approval", `I refuse. Not this: ${JSON.stringify(approval)}`, /not valid/],
  ])("gets no pull request when the auditor %s", async (_kind, answer, reason) => {
    await start("high", { audits: [answer] });
    expect(await go()).toBe("finished");
    expectNoPr("audit-refused", reason);
    expect(row()?.audit?.approved).toBe(false);
  });

  it("gets no pull request when the patch is refused", async () => {
    await start("high");
    crew.fakes.fail("patch", { kind: "refused", message: "touches other files" });
    expect(await go()).toBe("finished");
    expectNoPr("patch-refused", /touches other files/);
  });

  it("gets no pull request when Tirion's own SonarQube check finds issues", async () => {
    await start("high", { world: { vortex: "issues" } });
    expect(await go()).toBe("finished");
    expectNoPr("patch-refused", /SonarQube/);
    expect(called("validate")).toBe(0);
  });

  it("goes on at the blocked step once woken", async () => {
    await start("high");
    crew.fakes.fail("validate", { times: 3 });
    expect(await go()).toBe("parked-blocked");
    expect(row()).toMatchObject({ state: "parked-blocked", reason: "connection reset", patch: { baseCommit: commit } });
    expect(await go()).toBe("parked-blocked");
    expect(await go(true)).toBe("finished");
    expect(called("patch")).toBe(1);
    expect(called("validate")).toBe(4);
    expect(row()?.outcome).toBe("pr-opened");
    expect(row()).not.toHaveProperty("reason", "connection reset");
  });

  it("is blocked when it fails again after one wake", async () => {
    await start("high");
    crew.fakes.fail("openPr", { times: 6 });
    expect(await go()).toBe("parked-blocked");
    expect(await go(true)).toBe("finished");
    expect(called("openPr")).toBe(6);
    expect(row()).toMatchObject({ state: "done", outcome: "blocked", reason: "connection reset" });
  });

  it("waits for a model provider that is down", async () => {
    const down = Object.assign(new Error("overloaded"), { status: 529 });
    await start("high", { audits: [down, down, down, JSON.stringify(approval)] });
    expect(await go()).toBe("parked-blocked");
    expect(await go(true)).toBe("finished");
    expect(called("patch")).toBe(1);
    expect(row()?.outcome).toBe("pr-opened");
  });

  it.each(["patch", "validate", "openPr", "gate", "markReady"])("records an unexpected error in %s", async (name) => {
    await start("high");
    crew.fakes.fail(name, { kind: "other", message: "a bug" });
    expect(await go()).toBe("finished");
    expect(row()).toMatchObject({ state: "done", outcome: "error", reason: "a bug" });
  });

  it("is not cleaned up by the workflow of another confidence", async () => {
    await start("low");
    expect(await crew.run(cleanupWorkflow(crew.deps, "high"), unit)).toBe("finished");
    expectNoPr("error", /low/);
    expect(called("patch")).toBe(0);
  });
});

describe.each(["high", "medium", "low"] as const)("a %s unit", (confidence) => {
  it.each([
    ["is report-only", () => crew.store.upsertSurvey(survey({ reportOnly: true })), /report-only/],
    ["was not surveyed at its commit", () => (unit = { ...unit, commit: later }), /not surveyed/],
  ])("is kept when its repository %s", async (_kind, change, reason) => {
    await start(confidence);
    change();
    expect(await go()).toBe("finished");
    expectNoPr("kept", reason);
    expect(called("patch")).toBe(0);
    expect(crew.steps()).toHaveLength(2);
  });
});

describe("a medium unit", () => {
  it("gets no pull request until it is approved", async () => {
    await start("medium");
    expect(await go()).toBe("parked-approval");
    expect(crew.steps()).toEqual([...REVIEW, "await_approval"]);
    expect(row()).toMatchObject({ state: "parked-approval", audit: approval });
    expect(await go(true)).toBe("parked-approval");
    expect(called("openPr")).toBe(0);

    decide("approved");
    expect(await go(true)).toBe("finished");
    expect(crew.steps()).toEqual([
      ...REVIEW,
      ...["await_approval", "await_approval", "await_approval"],
      ...FRESH,
      ...PUBLISH,
    ]);
    expect(called("patch") + called("validate")).toBe(2);
    expect(called("references")).toBe(0);
    expect(crew.fakes.prs()).toHaveLength(1);
    expect(row()?.outcome).toBe("pr-opened");
  });

  it("that is rejected is suppressed and gets no pull request", async () => {
    await start("medium", { world: { codeHashes: { [commit]: "hash1" } } });
    await go();
    decide("rejected");
    expect(await go(true)).toBe("finished");
    expectNoPr("rejected", /rejected/);
    expect(crew.steps().slice(-2)).toEqual(["await_approval", "record"]);
    expect(crew.store.isSuppressed(repo, candidate("foo").key, "hash1")).toBe(true);
  });

  it("stays rejected while suppressing it fails", async () => {
    await start("medium");
    await go();
    decide("rejected");
    crew.fakes.fail("codeHash", { times: 6 });
    expect(await crew.jobs.state("job")).toBe("parked-approval");
    expect(await go(true)).toBe("parked-blocked");
    expect(row()).toMatchObject({ state: "parked-blocked", outcome: "rejected" });
    expect(await go(true)).toBe("finished");
    expectNoPr("rejected", /rejected/);
  });
});

describe("a low unit", () => {
  it("is not patched before it is approved", async () => {
    await start("low");
    expect(await go()).toBe("parked-approval");
    expect(called("patch")).toBe(0);
    expect(crew.auditor.calls).toBe(0);
    decide("approved");
    expect(await go(true)).toBe("finished");
    expect(crew.steps()).toEqual(["await_approval", "await_approval", ...REVIEW, ...FRESH, ...PUBLISH]);
    expect(pr()).toMatchObject({ draft: false });
  });

  it("that is rejected is never patched", async () => {
    await start("low");
    decide("rejected");
    expect(await go()).toBe("finished");
    expectNoPr("rejected", /rejected/);
    expect(called("patch")).toBe(0);
  });

  it("traces its evidence again when a newer survey has replaced it", async () => {
    await start("low");
    decide("approved");
    crew.store.upsertFinding(finding(candidate("foo"), { commit: later }));
    expect(await go()).toBe("finished");
    expect(crew.fakes.calls("references")).toMatchObject([{ args: [repo, commit, "foo"] }]);
    expect(row()?.outcome).toBe("pr-opened");
  });
});

it("a unit with a finding that was kept after all is not patched", async () => {
  await start("high");
  const [stored] = investigated(unit);
  if (stored) crew.store.upsertFinding({ ...stored, status: "kept", confidence: null, reasons: ["it is used"] });
  expect(await go()).toBe("finished");
  expectNoPr("kept", /foo is not dead: it is used/);
  expect(called("patch")).toBe(0);
});

describe("when main moves between the freshness check and the pull request", () => {
  /** Main moves just as the step that opens the pull request starts. */
  async function moveInOpenPr(confidence: Confidence, options: CrewOptions = {}, findings = [candidate("foo")]) {
    await start(confidence, options);
    unit = makeUnit(confidence, findings);
    for (const each of investigated(unit)) crew.store.upsertFinding(each);
    const onStep = crew.fakes.onStep.bind(crew.fakes);
    crew.deps.onStep = async (workflow, step) => {
      await onStep(workflow, step);
      if (step === "open_pr") crew.fakes.moveMain(later);
    };
    decide("approved");
  }

  it("traces every finding again at the new head, and opens the pull request as it is when all are still dead", async () => {
    await moveInOpenPr("high", {}, [candidate("foo"), candidate("bar")]);
    expect(await go()).toBe("finished");
    expect(crew.fakes.calls("references")).toMatchObject([{ args: [repo, later, "foo"] }, { args: [repo, later, "bar"] }]);
    expect([called("patch"), called("validate"), crew.auditor.calls]).toEqual([1, 1, 1]);
    expect(crew.fakes.prs()).toMatchObject([{ branch: `dead-code/${unit.key}-${commit.slice(0, 7)}`, draft: false }]);
    expect(row()).toMatchObject({ outcome: "pr-opened", patch: { baseCommit: commit } });
  });

  it("keeps all of it when one finding is now used", async () => {
    const world = { reports: { [later]: { bar: { compilerRefs: [ref] } } } };
    await moveInOpenPr("high", { world }, [candidate("foo"), candidate("bar")]);
    expect(await go()).toBe("finished");
    expectNoPr("kept", /^Main moved, and bar is not dead: it is used$/);
    expect(crew.steps().slice(-2)).toEqual(["open_pr", "record"]);
  });

  it.each<[Confidence, FakeWorld["reports"][string][string], RegExp]>([
    ["high", { testOnly: true }, /has only medium confidence/],
    ["medium", { unresolved: [ref] }, /has only low confidence/],
  ])("keeps the code of a %s unit when its confidence fell", async (confidence, report, reason) => {
    await moveInOpenPr(confidence, { world: { reports: { [later]: { foo: report } } } });
    expect(await go()).toBe("finished");
    expectNoPr("kept", reason);
  });

  it("keeps the code when the new commit is report-only", async () => {
    await moveInOpenPr("high");
    crew.store.upsertSurvey(survey({ commit: later, reportOnly: true }));
    expect(await go()).toBe("finished");
    expectNoPr("kept", /report-only/);
  });

  it.each(["findPr", "headOfMain", "references"])("opens nothing while %s fails, and checks again once woken", async (name) => {
    await moveInOpenPr("high", { world: { reports: { [later]: { foo: { compilerRefs: [ref] } } } } });
    const onStep = crew.deps.onStep?.bind(crew.deps);
    crew.deps.onStep = async (workflow, step) => {
      await onStep?.(workflow, step);
      if (step === "open_pr" && called("cleanup.open_pr") === 1) crew.fakes.fail(name, { times: 3 });
    };
    expect(await go()).toBe("parked-blocked");
    expect(called("openPr")).toBe(0);
    expect(await go(true)).toBe("finished");
    expectNoPr("kept", /foo is not dead/);
  });

  it("adopts a pull request that a failed attempt had opened after all, even when the code is now used", async () => {
    await start("high", { world: { reports: { [later]: { foo: { compilerRefs: [ref] } } } } });
    const openPr = crew.fakes.openPr.bind(crew.fakes);
    crew.deps.openPr = async (...args) => {
      await openPr(...args);
      throw new InfraError("the answer was lost");
    };
    expect(await go()).toBe("parked-blocked");
    crew.fakes.moveMain(later);
    expect(await go(true)).toBe("finished");
    expect(crew.fakes.prs()).toHaveLength(1);
    expect(called("references")).toBe(0);
    expect(pr()).toMatchObject({ number: 1, state: "open", gate: "passed" });
    expect(row()?.outcome).toBe("pr-opened");
  });
});

describe("when main moved before the pull request", () => {
  /** A medium unit, approved only after main moved. */
  async function approveAfterMove(options: CrewOptions = {}, before: () => void = () => {}) {
    await start("medium", options);
    expect(await go()).toBe("parked-approval");
    crew.fakes.moveMain(later);
    before();
    decide("approved");
    return go(true);
  }

  it("patches and validates again on the new commit when the code is still dead", async () => {
    expect(await approveAfterMove()).toBe("finished");
    expect(crew.fakes.calls("references")).toMatchObject([{ args: [repo, later, "foo"] }]);
    expect(crew.fakes.calls("patch")).toMatchObject([{ args: [unit.key, commit] }, { args: [unit.key, later] }]);
    expect(called("validate")).toBe(2);
    expect(crew.auditor.calls).toBe(1);
    expect(crew.fakes.prs()).toMatchObject([{ branch: `dead-code/${unit.key}-${later.slice(0, 7)}` }]);
    expect(row()).toMatchObject({ key: unit.key, commit, outcome: "pr-opened", patch: { baseCommit: later } });
  });

  it("keeps the code when it is now used", async () => {
    await approveAfterMove({ world: { reports: { [later]: { foo: { compilerRefs: [ref] } } } } });
    expectNoPr("kept", /foo/);
    expect(called("patch")).toBe(1);
  });

  it("keeps the code when its confidence fell", async () => {
    await approveAfterMove({ world: { reports: { [later]: { foo: { unresolved: [ref] } } } } });
    expectNoPr("kept", /low/);
  });

  it("still knows the opinion after a newer survey replaced the finding", async () => {
    const newer = finding(candidate("foo"), { commit: later });
    expect(await approveAfterMove({}, () => crew.store.upsertFinding(newer))).toBe("finished");
    expect(row()?.outcome).toBe("pr-opened");
  });

  it("opens nothing when the change is no longer the one reviewed", async () => {
    await approveAfterMove({ world: { diffs: { [later]: "-export const foo = 2;" } } });
    expectNoPr("kept", /main moved.*no longer the one/i);
    expect(row()?.patch?.baseCommit).toBe(commit);
    expect(called("validate")).toBe(1);
  });

  it("keeps the code when the new commit is report-only", async () => {
    await approveAfterMove({}, () => crew.store.upsertSurvey(survey({ commit: later, reportOnly: true })));
    expectNoPr("kept", /report-only/);
  });

  it.each(["high", "low"] as const)("keeps the code of a %s unit that is now used, after its audit", async (confidence) => {
    await start(confidence, { world: { main: later, reports: { [later]: { foo: { compilerRefs: [ref] } } } } });
    if (confidence === "low") decide("approved");
    expect(await go()).toBe("finished");
    expectNoPr("kept", /foo/);
    expect(crew.steps().slice(-3)).toEqual(["check_audit", "freshness", "record"]);
  });

  it("patches and validates a high unit again on the new commit when the code is still dead", async () => {
    await start("high", { world: { main: later } });
    expect(await go()).toBe("finished");
    expect(crew.steps()).toEqual([...REVIEW, ...FRESH, ...PUBLISH]);
    expect(crew.fakes.calls("patch")).toMatchObject([{ args: [unit.key, commit] }, { args: [unit.key, later] }]);
    expect(called("validate")).toBe(2);
    expect(crew.fakes.prs()).toMatchObject([{ branch: `dead-code/${unit.key}-${later.slice(0, 7)}` }]);
  });
});
