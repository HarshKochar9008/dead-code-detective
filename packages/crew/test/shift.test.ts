import { compareText } from "@dcd/contracts";
import { functionModel } from "@future-agi/omega-core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobState, Jobs } from "../src/index.ts";
import { CrewRunningError, createInvestigator } from "../src/index.ts";
import { IN_USE, MINUTE_MS, Night, STILL_DEAD, suspect, worldOf } from "./night.ts";
import { check, commit, later, repo } from "./workflow-helpers.ts";

const other = "owner/b";
const use = { path: "src/b.ts", line: 1, text: "use()" };
const nothing = () => {};
const times = (count: number, action: () => unknown = nothing) => Array.from({ length: count }, () => action);

/** Set by a test to make the job runner itself misbehave for some jobs. */
const broken = vi.hoisted(() => ({ run: undefined as ((threadId: string) => JobState | undefined) | undefined }));

vi.mock("../src/jobs.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/jobs.ts")>();
  return {
    ...original,
    openJobs: async (dir: string): Promise<Jobs> => {
      const jobs = await original.openJobs(dir);
      return { ...jobs, run: async (job) => broken.run?.(job.threadId) ?? jobs.run(job) };
    },
  };
});

let night: Night;

beforeEach(() => {
  broken.run = undefined;
});

afterEach(() => {
  vi.useRealTimers();
  night.close();
});

describe("a night with fakes", () => {
  it("surveys, investigates and cleans up, and each kind of unit ends as it should", async () => {
    night = new Night(worldOf("high1", "medium1", "low1", "kept1"));
    night.start();
    await night.run([() => night.decide("approved")]);

    expect(night.outcomes()).toEqual({
      "src/high1.ts": "pr-opened",
      "src/medium1.ts": "pr-opened",
      "src/low1.ts": "pr-opened",
    });
    expect(night.fakes.prs()).toHaveLength(3);
    expect(night.store.finding(repo, suspect("kept1").key)?.status).toBe("kept");
    const keys = night.store.units().map(({ key }) => key);
    const deadKeys = night.store.findings({ status: "dead" }).map(({ unitKey }) => unitKey ?? "");
    expect(deadKeys.toSorted(compareText)).toEqual(keys.toSorted(compareText));
  });

  it("puts all findings of one confidence in one file into one unit, and starts it once all are investigated", async () => {
    const candidates = ["high1", "high2", "medium1"].map((symbol) => suspect(symbol, "src/a.ts"));
    night = new Night({ ...worldOf("high1", "high2", "medium1"), candidates });
    night.start();
    await night.run();
    expect(night.store.units().map(({ confidence, findingKeys }) => [confidence, findingKeys.length])).toEqual([
      ["high", 2],
      ["medium", 1],
    ]);
    const steps = night.steps();
    expect(steps.lastIndexOf("investigate.record")).toBeLessThan(steps.indexOf("cleanup.patch"));
    expect(night.fakes.prs()).toHaveLength(1);
  });

  it("names the right agent for every step, and tells the story in the log", async () => {
    night = new Night(worldOf("medium1"));
    night.start();
    await night.run([() => night.decide("approved")]);

    const started = night.events("step.started").map(({ agent, message }) => [/^Started (\w+)/.exec(message)?.[1], agent]);
    expect(Object.fromEntries(started)).toEqual({
      baseline: "test-engineer",
      scan: "scout",
      references: "archaeologist",
      opinion: "investigator",
      check_opinion: "investigator",
      score: "investigator",
      patch: "cleaner",
      validate: "test-engineer",
      audit: "auditor",
      check_audit: "auditor",
      await_approval: "system",
      freshness: "archaeologist",
      repatch: "cleaner",
      revalidate: "test-engineer",
      open_pr: "system",
      confirm_gate: "system",
      record: "system",
    });
    for (const kind of ["verdict", "patch", "validation", "audit", "pr", "gate"]) {
      expect(night.events(kind), kind).toHaveLength(1);
    }
    const [shift] = night.store.shifts();
    const log = night.log(shift?.id ?? "");
    expect(log).toContain("medium1 in src/medium1.ts is dead, with medium confidence: no references");
    expect(log).toContain("Removed medium1 from src/medium1.ts");
    expect(log).toContain("Opened draft pull request #1");
    expect(log).toContain("Waiting for a person to approve or reject");
    expect(log).not.toMatch(/undefined|\[object/);
    expect(night.events().filter(({ shiftId }) => shiftId === shift?.id)).toHaveLength(log.trim().split("\n").length);
  });

  it("only reports on a repository whose checks fail already", async () => {
    night = new Night({ ...worldOf("high1"), baseline: [check("types", "fail"), check("tests", "pass", 3)] });
    night.start();
    await night.run();
    expect(night.store.findings({ status: "dead" })).toHaveLength(1);
    expect(night.store.units()).toEqual([]);
  });

  it("keeps fake runs apart from real ones in every line of the log", async () => {
    night = new Night();
    night.start();
    await night.run([], { label: "fake" });
    const [shift] = night.store.shifts();
    expect(shift?.id).toMatch(/^fake-/);
    expect(night.events().every(({ shiftId, message }) => shiftId.startsWith("fake-") && message.startsWith("[fake] "))).toBe(true);
    expect(night.log(shift?.id ?? "")).toContain("Running with fakes: nothing here is real");
  });
});

describe("commands", () => {
  it("refuses a start without proper repositories, a second start, and a stop without a shift", async () => {
    night = new Night();
    night.store.enqueueCommand("stop", {});
    night.store.enqueueCommand("start", { repos: ["../etc"] });
    night.start();
    night.start(other);
    await night.run();
    expect(night.store.shifts().map(({ repos }) => repos)).toEqual([[repo]]);
    expect(night.events("command.refused").map(({ message }) => message)).toEqual([
      expect.stringContaining("no shift is running"),
      expect.stringContaining("repos"),
      expect.stringContaining("already running"),
    ]);
  });

  it("reads repos.json again before a shift, and refuses repositories that it does not list or that are on hold", async () => {
    night = new Night();
    const listed = [{ repo }, { repo: other, hold: "it is too large" }];
    const reloadRepos = vi.fn(() => listed);
    night.start(other);
    night.start("owner/unlisted");
    night.start();
    await night.run([], { reloadRepos });
    expect(reloadRepos).toHaveBeenCalledTimes(3);
    expect(night.store.shifts().map(({ repos }) => repos)).toEqual([[repo]]);
    expect(night.events("command.refused").map(({ message }) => message)).toEqual([
      expect.stringContaining("owner/b is on hold: it is too large"),
      expect.stringContaining("owner/unlisted is not listed in repos.json"),
    ]);
  });

  it("says why when repos.json cannot be read before a shift", async () => {
    night = new Night();
    night.start();
    await night.run([], {
      reloadRepos: () => {
        throw new Error("repos.json is not valid");
      },
    });
    expect(night.store.shifts()).toEqual([]);
    expect(night.events("command.refused").map(({ message }) => message)).toEqual([expect.stringContaining("repos.json is not valid")]);
  });

  it.each([0.5, 24])("starts a shift of %s hours when the command says so, whatever the setting", async (hours) => {
    night = new Night();
    night.store.enqueueCommand("start", { repos: [repo], hours });
    await night.run([], { config: { shiftHours: 2 } });
    const [shift] = night.store.shifts();
    expect(Date.parse(shift?.endsAt ?? "") - Date.parse(shift?.startedAt ?? "")).toBe(hours * 60 * MINUTE_MS);
  });

  it.each([0, -1, 24.5, "7", null])("refuses a start with %j as its hours, and says why", async (hours) => {
    night = new Night();
    night.store.enqueueCommand("start", { repos: [repo], hours });
    await night.run();
    expect(night.store.shifts()).toEqual([]);
    expect(night.events("command.refused").map(({ message }) => message)).toEqual([
      expect.stringContaining("hours must be a number above 0 and at most 24"),
    ]);
  });

  it("stops after the current step, and goes on from there in the next shift", async () => {
    night = new Night(worldOf("high1", "high2"));
    night.start();
    const stopInScan = (step: string) => step === "survey.scan" && night.store.enqueueCommand("stop", {});
    await night.run(times(5), { onStep: stopInScan });
    expect(night.steps()).toEqual(["survey.baseline", "survey.scan"]);
    expect(night.store.activeShift()).toBeUndefined();
    expect(night.events("shift.stopping", "step.finished", "shift.ended").map(({ kind }) => kind)).toEqual([
      "step.finished",
      "step.finished",
      "shift.stopping",
      "shift.ended",
    ]);

    night.start();
    await night.run();
    expect(night.steps("survey")).toEqual(["survey.baseline", "survey.scan", "survey.record"]);
    expect(night.fakes.prs()).toHaveLength(2);
  });

  it("stops in the last step of a job without undoing its result", async () => {
    night = new Night();
    night.start();
    const stopInRecord = (step: string) => step === "cleanup.record" && night.store.enqueueCommand("stop", {});
    await night.run([nothing], { onStep: stopInRecord });
    expect(night.store.units()).toMatchObject([{ state: "done", outcome: "pr-opened" }]);
    night.start();
    await night.run();
    expect(night.store.units()).toMatchObject([{ state: "done", outcome: "pr-opened" }]);
    expect(night.steps("cleanup.record")).toHaveLength(1);
  });

  it.each<[string, () => void]>([
    ["a stop", () => night.store.enqueueCommand("stop", {})],
    ["SIGTERM", () => night.terminate()],
  ])("starts no job when %s comes while it looks for new commits", async (_kind, interrupt) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    night = new Night();
    night.start();
    const onHead = () => {
      interrupt();
      vi.advanceTimersByTime(1_000);
    };
    await night.run([], { onHead });
    expect(night.steps()).toEqual([]);
  });

  it("still handles what is approved after a stop, and nothing else", async () => {
    night = new Night(worldOf("medium1", "medium2"));
    night.start();
    let stops = 0;
    const stopInSecondPatch = (step: string) => {
      if (step === "cleanup.patch" && ++stops === 2) night.store.enqueueCommand("stop", {});
    };
    await night.run([...times(3), () => night.decide("approved"), ...times(3)], { onStep: stopInSecondPatch });
    expect(Object.values(night.outcomes()).map(String).sort(compareText)).toEqual(["pr-opened", "queued"]);
    expect(night.store.activeShift()).toBeUndefined();
  });

  it("cuts a long wait short when a command arrives", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    night = new Night();
    const arrive = () => {
      night.start();
      vi.advanceTimersByTime(1_000);
      expect(night.events("shift.started")).toHaveLength(1);
    };
    await night.run([arrive]);
    expect(night.fakes.prs()).toHaveLength(1);
  });
});

describe("the end of a shift", () => {
  it("at its time lets the running job finish, starts nothing more and is reported once", async () => {
    night = new Night(worldOf("high1", "high2"));
    night.start();
    const sleepInTrace = (step: string) => step === "investigate.references" && night.fakes.delay(61 * MINUTE_MS);
    await night.run(times(3), { config: { shiftHours: 1 }, onStep: sleepInTrace });
    expect(night.steps("investigate")).toHaveLength(5);
    expect(night.steps("cleanup")).toEqual([]);
    expect(night.events("shift.ended")).toHaveLength(1);
    expect(night.events("shift.ended")[0]?.message).toContain("1 h 1 min");

    await night.run(times(2));
    expect(night.events("shift.ended")).toHaveLength(1);
  });

  it("is checked every time, so an idle shift ends on time too", async () => {
    night = new Night(worldOf());
    night.start();
    await night.run(times(10), { config: { shiftHours: 0.75 } });
    const [shift] = night.store.shifts();
    expect(shift?.endedAt).toBe(shift?.endsAt);
    const idle = night.events("idle");
    expect(idle).toHaveLength(5);
    expect(idle[1]?.message).toContain("next check in 10 min");
  });
});

describe("being down", () => {
  it("is reported once on the next start, measured from the last heartbeat", async () => {
    night = new Night();
    night.start();
    await night.run();
    expect(night.events("shift.resumed")).toEqual([]);
    await night.fakes.delay(4 * MINUTE_MS + 12_000);
    await night.run();
    const resumed = night.events("shift.resumed");
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.message).toContain("4 min 12 s");
    expect(resumed[0]?.message).toContain("downtimeMs 252000");
  });

  it("is noticed by a live process whose heart stood still, and work goes on", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    night = new Night();
    night.start();
    const sleepOnce = async (step: string) => {
      if (step !== "survey.scan") return;
      await night.fakes.delay(5 * MINUTE_MS);
      vi.advanceTimersByTime(15_000);
      expect(night.store.lastHeartbeat()).toBe(night.fakes.now().toISOString());
      vi.advanceTimersByTime(15_000);
    };
    await night.run([], { onStep: sleepOnce });
    expect(night.events("crew.gap").map(({ message }) => message)).toEqual([expect.stringContaining("5 min 0 s")]);
    expect(night.fakes.prs()).toHaveLength(1);
  });
});

describe("a second crew on the same data folder", () => {
  it("is refused while the first one runs, and the first one is not disturbed", async () => {
    night = new Night();
    night.start();
    const second = vi.fn();
    await night.run([], {
      onStep: async (step) => {
        if (step === "survey.scan") await night.run().catch(second);
      },
    });
    expect(second).toHaveBeenCalledWith(new CrewRunningError());
    expect(night.events("crew.started")).toHaveLength(1);
    await night.run();
    expect(night.events("crew.started")).toHaveLength(2);
  });
});

describe("the budget", () => {
  it("stops model and Tirion steps in the middle of a job, while surveys and tracing go on", async () => {
    night = new Night(worldOf("high1", "high2", "high3"));
    night.start(repo, other);
    await night.run(times(3), { config: { maxModelCalls: 2 } });
    expect(night.steps("investigate.opinion")).toHaveLength(2);
    expect(night.steps("investigate.references")).toHaveLength(6);
    expect(night.steps("survey.record")).toHaveLength(2);
    expect(night.steps("cleanup")).toEqual([]);
    expect(night.events("budget.reached")).toHaveLength(1);
    expect(night.events("budget.reached")[0]?.message).toContain("2 model calls");

    night.store.enqueueCommand("stop", {});
    night.start(repo, other);
    await night.run();
    expect(night.steps("investigate.references")).toHaveLength(6);
    expect(night.fakes.prs()).toHaveLength(6);
    expect(night.events("budget.reached")).toHaveLength(1);
  });

  it("counts Tirion runs too, and a paused unit says why it waits", async () => {
    night = new Night(worldOf("high1", "high2"));
    night.start();
    await night.run([], { config: { maxTirionRuns: 1 } });
    expect(night.steps("cleanup")).toEqual(["cleanup.patch", "cleanup.validate"]);
    expect(night.steps("investigate.references")).toHaveLength(2);
    expect(night.steps("investigate.opinion")).toHaveLength(1);
    expect(night.store.units().map(({ state, reason }) => [state, reason])).toEqual([
      ["queued", expect.stringContaining("1 Tirion run")],
    ]);
  });

  it("is not exceeded by an agent that goes on using its tools, whose job then waits for the next shift", async () => {
    night = new Night(worldOf("high1", "high2"));
    const model = functionModel({
      id: "looks-first",
      respond: ({ messages }) =>
        messages.at(-1)?.role === "tool"
          ? JSON.stringify({ summary: "looked", objections: ["it is used"], cap: "low" })
          : { toolCalls: [{ id: `call-${model.calls}`, name: "git_log", arguments: { path: "." } }] },
    });
    night.fakes.agents.investigator = createInvestigator(model.id);
    night.fakes.providers = [model];
    night.start();
    await night.run(times(3), { config: { maxModelCalls: 3 } });
    expect(model.calls).toBe(3);
    const [first] = night.store.shifts();
    expect(night.store.use(first?.id ?? "", "model")).toBe(3);
    const parked = night.events("step.parked").filter(({ threadId }) => threadId?.startsWith("investigate"));
    expect(parked.map(({ message }) => message)).toEqual([
      expect.stringMatching(/Paused opinion .*this one has used its 3 model calls/),
    ]);

    night.store.enqueueCommand("stop", {});
    night.start();
    await night.run(times(4), { config: { maxModelCalls: 3 } });
    expect(model.calls).toBe(5);
    expect(night.store.findings().map(({ status }) => status)).toEqual(["dead", "dead"]);
    expect(night.steps("investigate.references")).toHaveLength(2);
  });

  it("is not exceeded by attempts to run Tirion again", async () => {
    night = new Night(worldOf("high1"));
    night.fakes.fail("patch", { times: 3 });
    night.start();
    await night.run(times(2), { config: { maxTirionRuns: 2 } });
    expect(night.fakes.calls("patch")).toHaveLength(2);
    expect(night.outcomes()).toEqual({ "src/high1.ts": "parked-blocked" });
  });

  it("does not hold back an approved change that needs no new patch", async () => {
    night = new Night(worldOf("medium1"));
    night.start();
    await night.run([() => night.decide("approved")], { config: { maxTirionRuns: 1 } });
    expect(night.outcomes()).toEqual({ "src/medium1.ts": "queued" });
    expect(night.steps("cleanup").at(-1)).toBe("cleanup.validate");
    night.store.enqueueCommand("stop", {});
    night.start();
    const audited = { config: { maxTirionRuns: 1, maxModelCalls: 1 } };
    await night.run([() => night.decide("approved")], audited);
    expect(night.outcomes()).toEqual({ "src/medium1.ts": "pr-opened" });
    expect(night.events("budget.reached")).toHaveLength(1);
  });
});

describe("the cap on open pull requests", () => {
  const names = Array.from({ length: 11 }, (_, i) => `high${i}`);

  it.each(["closed", "merged"] as const)("makes the eleventh unit wait until one is %s", async (state) => {
    night = new Night(worldOf(...names));
    night.start();
    await night.run(times(2));
    expect(night.fakes.prs()).toHaveLength(10);
    expect(night.events("pr-cap.reached")).toHaveLength(1);
    const waiting = night.store.units({ state: "queued" });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.reason).toContain("10 open");

    night.fakes.setPrState(repo, 4, state);
    await night.run(times(2));
    expect(night.fakes.prs()).toHaveLength(11);
    expect(Object.values(night.outcomes()).every((outcome) => outcome === "pr-opened")).toBe(true);
    expect(night.steps("cleanup.patch")).toHaveLength(11);
  });

  it("is counted for each repository, and keeps an approval that waits", async () => {
    night = new Night(worldOf("medium1", "medium2"));
    night.start(repo, other);
    const config = { maxOpenPrs: 1 };
    await night.run([() => night.decide("approved"), nothing], { config });
    expect(night.fakes.prs().map((pr) => pr.repo).sort(compareText)).toEqual([repo, other]);
    expect(night.store.units({ state: "queued" })).toHaveLength(2);

    night.fakes.setPrState(other, 1, "merged");
    await night.run(times(2), { config });
    expect(night.fakes.prs().filter((pr) => pr.repo === other)).toHaveLength(2);
    expect(night.fakes.prs().filter((pr) => pr.repo === repo)).toHaveLength(1);
    // Each of the four units waited once and was woken once, and the cap did not make anyone decide again.
    expect(night.steps("cleanup.await_approval")).toHaveLength(8);
  });

  it.each([
    ["opens the pull request of a waiting high unit on the new commit", {}, "pr-opened", 2],
    ["keeps the code of a waiting high unit that is now used", { high2: { compilerRefs: [use] } }, "kept", 1],
  ])("when main moves, %s", async (_result, reports, outcome, prs) => {
    night = new Night({ ...worldOf("high1", "high2"), reports: { [later]: reports } });
    night.start();
    const config = { maxOpenPrs: 1 };
    await night.run([], { config });
    expect(night.steps("cleanup").at(-1)).toBe("cleanup.check_audit");
    night.fakes.moveMain(later);
    await night.run(times(2), { config });
    expect(night.store.survey(repo, later)).toBeDefined();

    night.fakes.setPrState(repo, 1, "merged");
    await night.run(times(3), { config });
    const [unit] = night.store.units().filter(({ path }) => path === "src/high2.ts");
    expect(unit).toMatchObject({ commit, state: "done", outcome });
    expect(night.fakes.prs()).toHaveLength(prs);
    expect(night.fakes.prs().slice(1).every(({ branch }) => branch.endsWith("-bbbbbbb"))).toBe(true);
    expect(night.events("job.superseded")).toEqual([]);
  });
});

describe.each(["high", "medium", "low"])("a %s unit that passed its freshness check before main moved", (confidence) => {
  const path = `src/${confidence}1.ts`;

  /** Runs until the unit waits, which it does because of what happens in this step. */
  async function waitIn(step: string, happens: () => void): Promise<void> {
    night = new Night(worldOf(`${confidence}1`));
    night.start();
    const onStep = (name: string) => name === step && happens();
    await night.run([() => night.decide("approved")], { onStep });
    expect(night.steps("cleanup").at(-1)).toBe(step);
    expect(night.fakes.prs()).toEqual([]);
  }

  async function stopAndGoOn(head: string): Promise<void> {
    await waitIn("cleanup.freshness", () => night.store.enqueueCommand("stop", {}));
    expect(night.outcomes()).toEqual({ [path]: "queued" });
    night.fakes.moveMain(head);
    night.start();
    await night.run(times(2));
  }

  async function blockAndGoOn(head: string): Promise<void> {
    await waitIn("cleanup.open_pr", () => night.fakes.fail("openPr", { times: 3 }));
    expect(night.outcomes()).toEqual({ [path]: "parked-blocked" });
    night.fakes.moveMain(head);
    await night.run(times(5));
  }

  describe.each([
    ["was stopped", stopAndGoOn],
    ["was blocked while opening the pull request", blockAndGoOn],
  ])("and %s", (_kind, waitAndGoOn) => {
    it("is kept when main now uses its code", async () => {
      await waitAndGoOn(IN_USE);
      const reason = `Main moved, and ${confidence}1 is not dead: it is used`;
      expect(night.store.units()).toMatchObject([{ commit, state: "done", outcome: "kept", reason }]);
      expect(night.fakes.prs()).toEqual([]);
      expect(night.store.finding(repo, suspect(`${confidence}1`).key)).toMatchObject({ commit: IN_USE, status: "kept" });
    });

    it("gets its pull request as it is when its code is still dead", async () => {
      await waitAndGoOn(STILL_DEAD);
      expect(night.outcomes()).toEqual({ [path]: "pr-opened" });
      expect(night.fakes.prs()).toMatchObject([{ branch: expect.stringMatching(/-aaaaaaa$/) as string }]);
      expect(night.fakes.calls("patch")).toHaveLength(1);
      expect(night.fakes.calls("validate")).toHaveLength(1);
    });
  });
});

describe("a high unit whose change is made again after its freshness check", () => {
  const config = { maxModelCalls: 2 };

  /** Main moves during the audit, which uses the last model call, so the second patch waits for the next shift. */
  async function waitForBudget(): Promise<void> {
    night = new Night(worldOf("high1"));
    night.start();
    const moveInAudit = (step: string) => step === "cleanup.audit" && night.fakes.moveMain(later);
    await night.run(times(2), { config, onStep: moveInAudit });
    expect(night.steps("cleanup").at(-1)).toBe("cleanup.freshness");
    expect(night.store.head(repo)?.commit).toBe(later);
    expect(night.outcomes()).toEqual({ "src/high1.ts": "queued" });
  }

  async function nextShift(): Promise<void> {
    night.store.enqueueCommand("stop", {});
    night.start();
    await night.run(times(2), { config });
  }

  it("goes on in the next shift when main is still where that check saw it", async () => {
    await waitForBudget();
    await nextShift();
    expect(night.outcomes()).toEqual({ "src/high1.ts": "pr-opened" });
    expect(night.fakes.prs()).toMatchObject([{ branch: expect.stringMatching(/-bbbbbbb$/) as string }]);
    expect(night.steps("investigate.opinion")).toHaveLength(1);
  });

  it("waits for the next shift when main moved again, and is kept there because its code is now used", async () => {
    await waitForBudget();
    night.fakes.moveMain(IN_USE);
    await night.run(times(2), { config });
    expect(night.outcomes()).toEqual({ "src/high1.ts": "queued" });
    await nextShift();
    expect(night.outcomes()).toEqual({ "src/high1.ts": "kept" });
    expect(night.store.finding(repo, suspect("high1").key)).toMatchObject({ commit: IN_USE, status: "kept" });
    expect(night.fakes.prs()).toEqual([]);
  });

  it("is kept in the same way when it was blocked in that second validation", async () => {
    night = new Night(worldOf("high1"));
    night.start();
    const onStep = (step: string) => {
      if (step === "cleanup.audit") night.fakes.moveMain(later);
      const isFirst = night.steps("cleanup.revalidate").length === 1;
      if (step === "cleanup.revalidate" && isFirst) night.fakes.fail("validate", { times: 3 });
    };
    await night.run([() => night.fakes.moveMain(IN_USE), ...times(5)], { onStep });
    expect(night.steps("cleanup.revalidate")).toHaveLength(2);
    expect(night.steps("cleanup").slice(-2)).toEqual(["cleanup.open_pr", "cleanup.record"]);
    expect(night.outcomes()).toEqual({ "src/high1.ts": "kept" });
    expect(night.fakes.prs()).toEqual([]);
  });
});

describe("the next shift", () => {
  async function twoShifts(between: () => void): Promise<void> {
    night.start();
    await night.run();
    night.store.enqueueCommand("stop", {});
    between();
    night.start();
    await night.run(times(2));
    expect(night.store.shifts()).toHaveLength(2);
  }

  it("repeats nothing on the same commit", async () => {
    night = new Night(worldOf("high1", "medium1", "kept1"));
    let before = 0;
    await twoShifts(() => (before = night.steps().length));
    expect(night.steps()).toHaveLength(before);
  });

  it("surveys a new commit, and leaves out code that already has an open pull request or waits for approval", async () => {
    night = new Night(worldOf("high1", "medium1", "kept1"));
    await twoShifts(() => night.fakes.moveMain(later));
    expect(night.steps("survey.scan")).toHaveLength(2);
    expect(night.fakes.calls("references").filter(({ args }) => args[1] === later)).toMatchObject([
      { args: [repo, later, "kept1"] },
    ]);
    expect(night.fakes.prs()).toHaveLength(1);
    expect(night.events("commit.new")).toHaveLength(1);
  });

  it("keeps the evidence of a change that waits for a person when main moves, and looks again once it is done", async () => {
    night = new Night(worldOf("medium1"));
    night.start();
    await night.run();
    const [waiting] = night.store.units({ state: "parked-approval" });
    const before = night.store.finding(repo, waiting?.findingKeys[0] ?? "");
    expect(before).toMatchObject({ commit, status: "dead", unitKey: waiting?.key });

    night.store.enqueueCommand("stop", {});
    night.fakes.moveMain(later);
    night.start();
    await night.run(times(2));
    // What the person decides on is still there, and the code is not looked at again while they decide.
    expect(night.store.finding(repo, before?.key ?? "")).toEqual(before);
    expect(night.fakes.calls("references").filter(({ args }) => args[1] === later)).toEqual([]);

    night.fakes.fail("patch", { kind: "refused", message: "the code is still used" });
    await night.run([() => night.decide("approved"), ...times(3)]);
    expect(night.store.unit(waiting?.key ?? "")).toMatchObject({ state: "done", outcome: "patch-refused" });
    // Investigated again on the new commit, as a finding of that commit, with no change yet.
    const after = night.store.finding(repo, before?.key ?? "");
    expect(after).toMatchObject({ commit: later, status: "dead" });
    expect(after?.unitKey).not.toBe(waiting?.key);
  });

  it("leaves what a person rejected as they saw it when main moved while they decided", async () => {
    night = new Night(worldOf("medium1"));
    night.start();
    await night.run();
    const [waiting] = night.store.units({ state: "parked-approval" });
    night.store.enqueueCommand("stop", {});
    night.fakes.moveMain(later);
    night.start();
    await night.run(times(2));
    const before = night.store.finding(repo, waiting?.findingKeys[0] ?? "");

    await night.run([() => night.decide("rejected"), ...times(3)]);
    expect(night.store.unit(waiting?.key ?? "")).toMatchObject({ state: "done", outcome: "rejected" });
    expect(night.store.finding(repo, before?.key ?? "")).toEqual(before);
  });

  it("drops a unit that was never begun when main moves, and makes a new one on the new commit", async () => {
    // Both units are made at once, and the only Tirion run goes to the first.
    const candidates = ["high1", "medium1"].map((symbol) => suspect(symbol, "src/a.ts"));
    night = new Night({ ...worldOf("high1", "medium1"), candidates });
    const config = { maxTirionRuns: 1 };
    night.start();
    await night.run([], { config });
    expect(night.store.units({ state: "queued" })).toHaveLength(2);
    night.fakes.moveMain(later);
    await night.run(times(2), { config });
    expect(night.events("job.superseded")).toHaveLength(1);
    const [dropped, ...others] = night.store.units({ state: "done" });
    expect(others).toEqual([]);
    expect(dropped).toMatchObject({ commit, outcome: "kept", reason: expect.stringContaining("Main moved") as string });

    night.store.enqueueCommand("stop", {});
    night.start();
    await night.run(times(2));
    const { confidence, findingKeys } = dropped ?? {};
    expect(night.store.units().filter((unit) => unit.commit === later)).toMatchObject([{ confidence, findingKeys }]);
    expect(night.events("job.superseded")).toHaveLength(1);
  });

  it("does not report a rejected finding while its code is unchanged", async () => {
    night = new Night(worldOf("medium1"));
    night.start();
    await night.run([() => night.decide("rejected")]);
    expect(night.outcomes()).toEqual({ "src/medium1.ts": "rejected" });
    await twoShifts(() => night.fakes.moveMain(later));
    expect(night.store.survey(repo, later)?.candidates).toBe(0);
    expect(night.steps("cleanup.patch")).toHaveLength(1);
  });

  it("does not report a finding whose pull request a person closed, unless its code changed", async () => {
    const changed = "c".repeat(40);
    const world = worldOf("high1");
    night = new Night({ ...world, codeHashes: { [commit]: "h1", [later]: "h1", [changed]: "h2" } });
    night.start();
    await night.run();
    night.fakes.setPrState(repo, 1, "closed");
    night.fakes.moveMain(later);
    await night.run(times(3));
    expect(night.events("pr.closed")[0]?.message).toContain("#1");
    expect(night.store.pr(repo, 1)?.state).toBe("closed");
    expect(night.store.survey(repo, later)?.candidates).toBe(0);

    night.fakes.moveMain(changed);
    await night.run(times(3));
    expect(night.store.survey(repo, changed)?.candidates).toBe(1);
    expect(night.fakes.prs()).toHaveLength(2);
  });
});

describe("checking while idle", () => {
  it("marks a pull request ready when its gate passes only later", async () => {
    const pending = Array.from({ length: 83 }, () => "pending" as const);
    night = new Night({ ...worldOf("high1"), gates: [...pending, "passed"] });
    night.start();
    await night.run(times(8));
    expect(night.events("job.finished").at(-1)?.message).toContain("gave no result in time");
    expect(night.store.pr(repo, 1)).toMatchObject({ draft: false, gate: "passed" });
    expect(night.fakes.prs()[0]?.draft).toBe(false);
    expect(night.events("gate").at(-1)?.message).toContain("#1");
  });

  it("goes on after a check that failed", async () => {
    night = new Night();
    night.fakes.fail("headOfMain");
    night.start();
    await night.run([nothing]);
    expect(night.events("check.failed").map(({ message }) => message)).toEqual([expect.stringContaining("connection reset")]);
    expect(night.fakes.prs()).toHaveLength(1);
  });

  it("goes on being quiet without a shift, but still sees a pull request being closed", async () => {
    night = new Night();
    night.start();
    await night.run([() => night.store.enqueueCommand("stop", {})]);
    const idle = night.events("idle").length;
    night.fakes.setPrState(repo, 1, "closed");
    await night.run(times(3));
    expect(night.events("idle")).toHaveLength(idle);
    expect(night.events("pr.closed")).toHaveLength(1);
  });
});

describe("a job that goes wrong", () => {
  it("is woken once, 30 minutes after it was blocked", async () => {
    night = new Night(worldOf("high1"));
    night.fakes.fail("references", { times: 3 });
    night.start();
    let blockedAt = 0;
    const note = () => (blockedAt ||= Date.parse(night.events("step.parked")[0]?.ts ?? ""));
    await night.run(times(4, note));
    const [, woken] = night.events("step.started").filter(({ message }) => message.includes("references"));
    expect(Date.parse(woken?.ts ?? "") - blockedAt).toBe(30 * MINUTE_MS);
    expect(woken?.message).toContain("attempt 2");
    expect(night.fakes.prs()).toHaveLength(1);
  });

  it.each<[string, (threadId: string) => JobState]>([
    ["ends as failed", () => "failed"],
    [
      "throws",
      () => {
        throw new Error("the database is gone");
      },
    ],
  ])("is recorded as an error when it %s, and the next one runs", async (_kind, breakIt) => {
    night = new Night(worldOf("high1", "high2", "high3"));
    const bad = [`investigate:${repo}@${commit}:${suspect("high1").key}`];
    broken.run = (threadId) => {
      const unit = night.store.units().find(({ path }) => path === "src/high2.ts");
      return bad.includes(threadId) || (unit && threadId.endsWith(unit.key)) ? breakIt(threadId) : undefined;
    };
    night.start();
    await night.run(times(2));
    expect(night.store.finding(repo, suspect("high1").key)?.reasons[0]).toMatch(/^error: /);
    expect(night.outcomes()).toEqual({ "src/high2.ts": "error", "src/high3.ts": "pr-opened" });
    expect(night.events("job.failed")).toHaveLength(2);
  });

  it("does not stop another repository when a survey fails", async () => {
    night = new Night(worldOf("high1"));
    broken.run = (threadId) => (threadId.startsWith(`survey:${repo}@`) ? "failed" : undefined);
    night.start(repo, other);
    await night.run(times(2));
    expect(night.events("job.failed")).toHaveLength(1);
    expect(night.fakes.prs().map((pr) => pr.repo)).toEqual([other]);
  });
});

describe("several repositories", () => {
  it("take turns, so a large one does not hold up the others", async () => {
    night = new Night(worldOf("high1", "high2", "high3", "kept1"));
    night.start(repo, other);
    await night.run();
    const jobs = night.events("step.started").filter(({ message }) => /^Started (baseline|references|patch)/.test(message));
    const turns = jobs.map((event) => event.repo);
    expect(turns).toEqual(Array.from({ length: turns.length / 2 }, () => [repo, other]).flat());
    expect(turns).toHaveLength(16);
  });
});
