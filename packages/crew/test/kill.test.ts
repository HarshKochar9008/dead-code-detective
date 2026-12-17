import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FakeCall, FakePr } from "@dcd/integrations";
import { openStore } from "@dcd/store";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type CrewScript, IN_USE, STILL_DEAD } from "./night.ts";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 600_000, maxConcurrency: 8 });

const childFile = fileURLToPath(new URL("fixtures/crew-child.ts", import.meta.url));
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dcd-kill-"));
  dirs.push(dir);
  return dir;
}

/** Runs the crew in its own process until it is done, or kills it once it says it hangs. Gives the signal, if any. */
async function crew(dir: string, script: CrewScript): Promise<NodeJS.Signals | null> {
  const child = spawn(process.execPath, [childFile, dir, JSON.stringify(script)]);
  let errors = "";
  child.stderr.on("data", (chunk) => (errors += String(chunk)));
  child.stdout.on("data", () => child.kill("SIGKILL"));
  await once(child, "close");
  if (!child.signalCode && child.exitCode !== 0) throw new Error(`The crew failed: ${errors}`);
  return child.signalCode;
}

const withoutTime = (row: object) => Object.fromEntries(Object.entries(row).filter(([name]) => name !== "updatedAt"));

/** Everything that must be the same however often the crew was killed. */
function resultOf(dir: string) {
  const store = openStore(join(dir, "data"));
  const events = store.eventsAfter(0, 100_000).map(({ event }) => event);
  const result = {
    findings: store.findings().map(withoutTime),
    units: store.units().map(withoutTime),
    prs: store.prs().map(withoutTime),
  };
  store.close();
  const calls = readFileSync(join(dir, "fakes", "calls.jsonl"), "utf8").trim().split("\n");
  const steps: Record<string, number> = {};
  for (const { name } of calls.map((line) => JSON.parse(line) as FakeCall)) {
    if (name.includes(".")) steps[name] = (steps[name] ?? 0) + 1;
  }
  const { prs } = JSON.parse(readFileSync(join(dir, "fakes", "state.json"), "utf8")) as { prs: FakePr[] };
  return { result, steps, opened: prs.map(({ branch, draft }) => ({ branch, draft })), events };
}

const FIRST = ["survey.baseline", "survey.scan", "survey.record"];
const INVESTIGATE = ["references", "opinion", "check_opinion", "score", "record"].map((step) => `investigate.${step}`);
const REVIEW = ["patch", "validate", "audit", "check_audit"];
const FRESH = ["freshness", "repatch", "revalidate"];
const PUBLISH = ["open_pr", "confirm_gate", "record"];
const cleanup = (...steps: string[]) => steps.map((step) => `cleanup.${step}`);

/** The steps to kill the crew in, with the step that then runs twice. The functions hang after their effect. */
const inStep = (names: string[]) => names.map((name): [string, string] => [name, name]);
const AFTER_EFFECT: [string, string][] = [
  ["codeHash", "survey.scan"],
  ["investigator", "investigate.opinion"],
  ["patch", "cleanup.patch"],
  ["openPr", "cleanup.open_pr"],
  ["gate", "cleanup.confirm_gate"],
  ["markReady", "cleanup.confirm_gate"],
];

const SCENARIOS: [string, CrewScript, [string, string][]][] = [
  [
    "high finding",
    { symbol: "high1" },
    [...inStep([...FIRST, ...INVESTIGATE, ...cleanup(...REVIEW, ...FRESH, ...PUBLISH)]), ...AFTER_EFFECT],
  ],
  ["high finding while main moves", { symbol: "high1", moveMain: true }, inStep(cleanup(...FRESH, ...PUBLISH))],
  ["medium finding", { symbol: "medium1" }, inStep(cleanup(...REVIEW, "await_approval", ...FRESH, ...PUBLISH))],
  [
    "low finding while main moves",
    { symbol: "low1", moveMain: true },
    inStep(cleanup("await_approval", ...REVIEW, ...FRESH, ...PUBLISH)),
  ],
];

describe.concurrent.each(SCENARIOS)("a night with one %s", (_name, script, kills) => {
  let calm: ReturnType<typeof resultOf>;

  beforeAll(async () => {
    const dir = newDir();
    expect(await crew(dir, script)).toBeNull();
    calm = resultOf(dir);
  });

  it("runs every step of the workflow and opens one pull request", () => {
    expect(calm.opened).toHaveLength(1);
    expect(calm.opened[0]?.branch).toMatch(script.moveMain ? /-bbbbbbb$/ : /-aaaaaaa$/);
    for (const [, step] of kills) expect(calm.steps, step).toHaveProperty([step]);
    expect(calm.result.units).toMatchObject([{ state: "done", outcome: "pr-opened" }]);
    const twice = calm.events.filter(({ kind, message }) => kind === "step.started" && message.includes("attempt 2"));
    expect(twice).toHaveLength(script.symbol === "high1" ? 0 : 1);
  });

  it.each(kills)("killed in %s repeats only %s", async (hangIn, repeated) => {
    const dir = newDir();
    expect(await crew(dir, { ...script, hangIn })).toBe("SIGKILL");
    expect(await crew(dir, script)).toBeNull();
    const { result, steps, opened, events } = resultOf(dir);

    expect(steps).toEqual({ ...calm.steps, [repeated]: (calm.steps[repeated] ?? 0) + 1 });
    expect(opened).toEqual(calm.opened);
    expect(result).toEqual(calm.result);
    expect(events.filter(({ kind }) => kind === "shift.resumed")).toHaveLength(1);
    expect(events.filter(({ kind }) => kind === "job.finished")).toHaveLength(
      calm.events.filter(({ kind }) => kind === "job.finished").length,
    );
  });
});

describe.concurrent.each(["high1", "medium1", "low1"])("a crew killed after the freshness check of %s", (symbol) => {
  /** Kills the crew, and starts it again once main has moved. */
  async function killedIn(hangIn: string, main: string) {
    const dir = newDir();
    expect(await crew(dir, { symbol, hangIn })).toBe("SIGKILL");
    expect(await crew(dir, { symbol, main })).toBeNull();
    return resultOf(dir);
  }

  // The second place is in `open_pr`, where a look for an earlier pull request is the first thing that happens.
  describe.each(["cleanup.repatch", "findPr"])("in %s", (hangIn) => {
    it("opens nothing when main now uses the code", async () => {
      const { result, opened } = await killedIn(hangIn, IN_USE);
      expect(opened).toEqual([]);
      const reason = expect.stringContaining(`Main moved, and ${symbol} is not dead`) as string;
      expect(result.units).toMatchObject([{ state: "done", outcome: "kept", reason }]);
    });

    it("opens the pull request as it is when the code is still dead", async () => {
      const { result, steps, opened } = await killedIn(hangIn, STILL_DEAD);
      expect(opened).toEqual([{ branch: expect.stringMatching(/-aaaaaaa$/) as string, draft: false }]);
      expect(result.units).toMatchObject([{ state: "done", outcome: "pr-opened" }]);
      expect([steps["cleanup.patch"], steps["cleanup.validate"]]).toEqual([1, 1]);
    });
  });

  it("once its pull request was open adopts that one, even when main now uses the code", async () => {
    const { result, opened } = await killedIn("openPr", IN_USE);
    expect(opened).toHaveLength(1);
    expect(result.prs).toMatchObject([{ number: 1, state: "open" }]);
    expect(result.units).toMatchObject([{ state: "done", outcome: "pr-opened" }]);
  });
});

describe.concurrent("other kills", () => {
  it("in a job that was just woken by an approval keeps the approval and opens one pull request", async () => {
    const dir = newDir();
    const script = { symbol: "medium1", hangOnApproval: true };
    expect(await crew(dir, script)).toBe("SIGKILL");
    expect(await crew(dir, script)).toBeNull();
    const { steps, opened } = resultOf(dir);
    expect(steps["cleanup.await_approval"]).toBe(3);
    expect(steps["cleanup.patch"]).toBe(1);
    expect(opened).toHaveLength(1);
  });

  it("one after another still give one pull request", async () => {
    const dir = newDir();
    const script = { symbol: "high1" };
    const places = ["survey.scan", "investigate.opinion", "cleanup.patch", "cleanup.patch", "openPr", "markReady"];
    for (const hangIn of places) expect(await crew(dir, { ...script, hangIn })).toBe("SIGKILL");
    expect(await crew(dir, script)).toBeNull();
    const { steps, opened, events } = resultOf(dir);
    expect(steps["cleanup.patch"]).toBe(3);
    expect(steps["cleanup.validate"]).toBe(1);
    expect(opened).toHaveLength(1);
    expect(events.filter(({ kind }) => kind === "shift.resumed")).toHaveLength(6);
  });
});
