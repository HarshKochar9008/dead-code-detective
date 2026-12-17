import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type JsonValue, WorkflowThreadBusyError, workflowInterrupt } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Jobs, type JobsOptions, openJobs } from "../src/index.ts";
import { realDelay } from "../src/time.ts";
import { type ChildScript, type Step, callsFile, decisionFile, threadId, threeToolJob, waitForDecision } from "./helpers.ts";

vi.setConfig({ testTimeout: 300_000 });
// Still waits for real, but tells how long it was asked to, which does not depend on the speed of the machine.
vi.mock("../src/time.ts", { spy: true });

/** Only bounds a test that fails. */
const PATIENT = { timeout: 20_000 };

const childFile = fileURLToPath(new URL("fixtures/job-child.ts", import.meta.url));

let dir: string;
let opened: Jobs[];
let jobs: Jobs;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "dcd-crew-"));
  opened = [];
  vi.mocked(realDelay).mockClear();
  jobs = await open();
});

afterEach(() => {
  for (const each of opened) each.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(options?: JobsOptions): Promise<Jobs> {
  const next = await openJobs(join(dir, "data"), options);
  opened.push(next);
  return next;
}

/** Runs the job in its own process, killed once it says it hangs. Gives the job's state, or the signal that ended it. */
async function child(script: ChildScript = {}): Promise<string> {
  const running = spawn(process.execPath, [childFile, dir, JSON.stringify(script)]);
  let output = "";
  let errors = "";
  running.stdout.on("data", (chunk) => {
    output += String(chunk);
    if (output.includes("hanging")) running.kill("SIGKILL");
  });
  running.stderr.on("data", (chunk) => (errors += String(chunk)));
  await once(running, "close");
  if (running.signalCode) return running.signalCode;
  if (running.exitCode !== 0) throw new Error(`The child failed: ${errors}`);
  return output.trim();
}

function calls(): string[] {
  return existsSync(callsFile(dir)) ? readFileSync(callsFile(dir), "utf8").trim().split("\n") : [];
}

function decide(decision: string): void {
  writeFileSync(decisionFile(dir), decision);
}

const state = () => jobs.state(threadId);

/** Holds step "two" until `release` is called. */
function held() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { release, job: threeToolJob(dir, { two: () => gate }) };
}

describe("opening", () => {
  it("creates the folder and the database, where an unknown job is new", async () => {
    expect(existsSync(join(dir, "data", "omega.sqlite"))).toBe(true);
    expect(await state()).toBe("new");
  });
});

describe("a job killed with SIGKILL", () => {
  it.each<[Step, string[]]>([
    ["one", ["one", "one", "two", "three"]],
    ["two", ["one", "two", "two", "three"]],
    ["three", ["one", "two", "three", "three"]],
  ])("inside step %s continues at that step, and never repeats once finished", async (hangIn, expected) => {
    expect(await child({ hangIn })).toBe("SIGKILL");
    expect(await state()).toBe("interrupted");
    expect(await child()).toBe("finished");
    expect(calls()).toEqual(expected);

    expect(await child()).toBe("finished");
    expect(await child({ wake: true })).toBe("finished");
    expect(calls()).toEqual(expected);
  });

  it("several times still runs each finished step once", async () => {
    for (const hangIn of ["two", "two", "three"] as const) expect(await child({ hangIn })).toBe("SIGKILL");
    expect(await child({ wake: true })).toBe("finished");
    expect(calls()).toEqual(["one", "two", "two", "two", "three", "three"]);
  });

  it("keeps the results of the steps it had finished, and reports events", async () => {
    await child({ hangIn: "two" });
    const outputs: unknown[] = [];
    const result = await jobs.run({
      ...threeToolJob(dir),
      onEvent: (event) => {
        if (event.kind === "workflow.finished") outputs.push(event.output);
      },
    });
    expect(result).toBe("finished");
    expect(outputs).toEqual([{ step: "one", pid: expect.any(Number) as number }]);
    expect(outputs).not.toEqual([{ step: "one", pid: process.pid }]);
  });

  it("after its last step, before the final save, is finished", async () => {
    expect(await child({ killOn: "workflow.finished" })).toBe("SIGKILL");
    expect(await child()).toBe("finished");
    expect(calls()).toEqual(["one", "two", "three"]);
  });
});

describe("a parked job", () => {
  it.each(["approval", "blocked"] as const)("for %s waits until it is woken with a decision", async (parkAs) => {
    const parked = `parked-${parkAs}`;
    expect(await child({ parkAs })).toBe(parked);
    expect(await state()).toBe(parked);
    expect(await child({ parkAs })).toBe(parked);
    expect(calls()).toEqual(["one", "two"]);

    expect(await child({ parkAs, wake: true })).toBe(parked);
    expect(await child({ parkAs, wake: true })).toBe(parked);
    expect(calls()).toEqual(["one", "two", "two", "two"]);

    decide("approved");
    expect(await child({ parkAs })).toBe(parked);
    expect(await child({ parkAs, wake: true })).toBe("finished");
    expect(calls()).toEqual(["one", "two", "two", "two", "two", "three"]);
  });

  it("stays parked when killed before the reason for waiting is fully saved", async () => {
    expect(await child({ parkAs: "approval", killOn: "workflow.waiting" })).toBe("SIGKILL");
    expect(await state()).toBe("parked-approval");
    decide("approved");
    expect(await child({ parkAs: "approval", wake: true })).toBe("finished");
    expect(calls()).toEqual(["one", "two", "two", "three"]);
  });

  it("is interrupted when killed in a step after its wake, and needs no second wake", async () => {
    await child({ parkAs: "approval" });
    decide("approved");
    expect(await child({ parkAs: "approval", wake: true, hangIn: "three" })).toBe("SIGKILL");
    expect(await state()).toBe("interrupted");
    expect(await child({ parkAs: "approval" })).toBe("finished");
    expect(calls()).toEqual(["one", "two", "two", "three", "three"]);
  });

  it("woken after the stop button was pressed pauses, then goes on to wait again", async () => {
    const job = threeToolJob(dir, { two: () => waitForDecision(dir, "approval") });
    await jobs.run(job);
    expect(await jobs.run({ ...job, wake: true, drain: AbortSignal.abort() })).toBe("paused");
    expect(await jobs.run(job)).toBe("parked-approval");
    decide("approved");
    expect(await jobs.run({ ...job, wake: true })).toBe("finished");
    expect(calls()).toEqual(["one", "two", "two", "two", "three"]);
  });

  it("for an unknown reason is failed", async () => {
    const job = threeToolJob(dir, { two: () => workflowInterrupt<JsonValue>({ kind: "other" }) });
    expect(await jobs.run(job)).toBe("failed");
  });
});

describe("a drained job", () => {
  it("is paused after the current step, and goes on without repeating it", async () => {
    expect(await child({ drainIn: "one" })).toBe("paused");
    expect(await state()).toBe("paused");
    expect(calls()).toEqual(["one"]);
    expect(await child()).toBe("finished");
    expect(calls()).toEqual(["one", "two", "three"]);
  });
});

describe("a failed job", () => {
  it("is not run again", async () => {
    expect(await child({ failIn: "two" })).toBe("failed");
    expect(await state()).toBe("failed");
    expect(await child()).toBe("failed");
    expect(await child({ wake: true })).toBe("failed");
    expect(calls()).toEqual(["one", "two"]);
  });
});

describe("unfinished jobs", () => {
  const listed = async () => (await jobs.unfinished()).map(({ state, nextStep }) => [state, nextStep]);

  it("are listed with the workflow, the input and the step they stand at", async () => {
    await child({ hangIn: "two" });
    expect(await jobs.unfinished()).toEqual([
      {
        threadId,
        workflowId: "three-tools",
        input: { unit: "u1" },
        state: "interrupted",
        nextStep: "two",
      },
    ]);
    await child();
    expect(await jobs.unfinished()).toEqual([]);
  });

  it.each<[string, ChildScript, string[]]>([
    ["paused", { drainIn: "one" }, ["paused", "two"]],
    ["parked", { parkAs: "approval" }, ["parked-approval", "two"]],
    ["blocked", { parkAs: "blocked" }, ["parked-blocked", "two"]],
  ])("include a %s one", async (_kind, script, expected) => {
    await child(script);
    expect(await listed()).toEqual([expected]);
  });

  it("leave out one that failed", async () => {
    await child({ failIn: "two" });
    expect(await listed()).toEqual([]);
  });
});

describe("a claim left by a process killed at the first checkpoint after a wake", () => {
  const wakes: [string, ChildScript, ChildScript][] = [
    ["parked", { parkAs: "approval" }, { parkAs: "approval", wake: true }],
    ["paused", { drainIn: "one" }, {}],
  ];
  const waits = () => vi.mocked(realDelay).mock.calls.map(([ms]) => ms);

  it.each(wakes)("is waited out by a %s job with at most 20 seconds of waiting", async (_kind, first, again) => {
    await child(first);
    decide("approved");
    expect(await child({ ...again, killOn: "workflow.checkpointed" })).toBe("SIGKILL");
    const before = calls();

    const job = threeToolJob(dir, again.parkAs && { two: () => waitForDecision(dir, "approval") });
    expect(await jobs.run({ ...job, wake: again.wake ?? false })).toBe("finished");
    const waited = waits().reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(2_000);
    expect(waited).toBeLessThanOrEqual(20_000);
    expect(calls()).toEqual([...before, "two", "three"]);
    expect(calls().filter((name) => name !== "two")).toEqual(["one", "three"]);
  });

  it("is not waited for once the job is drained", async () => {
    await child({ drainIn: "one" });
    await child({ killOn: "workflow.checkpointed" });
    const drain = new AbortController();
    // One wait is longer than the test may take, so it only passes when the drain ends that wait.
    const slow = await open({ retryMs: 600_000, giveUpMs: 600_000 });
    const running = slow.run({ ...threeToolJob(dir), drain: drain.signal });
    await vi.waitFor(() => expect(waits()).toEqual([600_000]), PATIENT);
    drain.abort();
    expect(await running).toBe("paused");
    expect(waits()).toEqual([600_000]);
  });

  it("ends in an error that names the job when it outlasts the retries", async () => {
    await child({ drainIn: "one" });
    await child({ killOn: "workflow.checkpointed" });
    const hasty = await open({ retryMs: 20, giveUpMs: 100 });
    await expect(hasty.run(threeToolJob(dir))).rejects.toThrow(threadId);
    expect(await state()).toBe("paused");
    expect(calls()).toEqual(["one", "two"]);
  });
});

describe("a job that is already running", () => {
  it("is not run again when the other caller finishes it during the retries", async () => {
    await jobs.run(threeToolJob(dir, { two: () => waitForDecision(dir, "approval") }));
    const { job, release } = held();
    const first = jobs.run({ ...job, wake: true });
    await vi.waitFor(() => expect(calls()).toHaveLength(3), PATIENT);

    const patient = await open({ retryMs: 20, giveUpMs: 20_000 });
    const second = patient.run({ ...job, wake: true });
    await sleep(100);
    release();
    expect(await Promise.all([first, second])).toEqual(["finished", "finished"]);
    expect(calls()).toEqual(["one", "two", "two", "three"]);
  });

  it("passes on any other error from Omega", async () => {
    const { job, release } = held();
    const first = jobs.run(job);
    await vi.waitFor(() => expect(calls()).toHaveLength(2), PATIENT);
    await expect(jobs.run(job)).rejects.toThrow(WorkflowThreadBusyError);
    release();
    expect(await first).toBe("finished");
    expect(calls()).toEqual(["one", "two", "three"]);
  });
});
