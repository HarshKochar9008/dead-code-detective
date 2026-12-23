import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareText } from "@dcd/contracts";
import { type Store, openStore } from "@dcd/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RealDepsOptions, extendDeps, fakeDeps, isRunning, main, pullPlug, realDelay } from "../src/index.ts";
import { Records } from "./report-helpers.ts";

vi.setConfig({ testTimeout: 300_000 });

// Only for a crew that runs in the test's own process. It would otherwise ask GitHub itself.
vi.mock("../src/real-crew.ts", () => ({
  realDeps: ({ store, dataDir }: RealDepsOptions) => {
    const fakes = fakeDeps({ dir: join(dataDir, "fakes"), store, world: { candidates: [], main: "a".repeat(40) } });
    return extendDeps(fakes, { now: () => new Date(), delay: realDelay });
  },
}));

const mainFile = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const plugFile = fileURLToPath(new URL("../../../scripts/pull-plug.ts", import.meta.url));
const STEP_MS = 300;

let dir: string;
let children: ChildProcess[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dcd-main-"));
  children = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const child of children) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

/** Starts the crew as `npm run crew` does, but in an empty folder. */
function start(...args: string[]) {
  const child = spawn(process.execPath, [mainFile, ...args], { cwd: dir });
  children.push(child);
  const output = { text: "" };
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output.text += String(chunk)));
  const ended = once(child, "close").then(() => child.exitCode ?? child.signalCode);
  const shows = (text: string) => vi.waitFor(() => expect(output.text).toContain(text), { timeout: 120_000, interval: 20 });
  return { child, output, ended, shows };
}

const startFakes = () => start("--fakes", "--step-ms", String(STEP_MS));

function logText(): string {
  const runs = join(dir, "runs-fakes");
  return readdirSync(runs).map((shift) => readFileSync(join(runs, shift, "log.txt"), "utf8")).join("");
}

describe("npm run crew", () => {
  it.each([[[]], [["--start"]]])("with %j and nothing set up lists what is missing, and touches nothing", async (args) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(args, { WORK_DIR: join(dir, "work") }, dir)).toBe(1);
    expect(errors).toHaveBeenCalledTimes(1);
    for (const name of ["repos.json", "GITHUB_TOKEN", "MODEL", "--fakes"]) expect(errors.mock.calls.join()).toContain(name);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("with --check lists the same, says whether the programs work, and touches nothing", async () => {
    const lines = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await main(["--check"], { WORK_DIR: join(dir, "work"), TIRION_BIN: process.execPath }, dir)).toBe(1);
    for (const text of ["PROBLEM", "GITHUB_TOKEN", "git version", process.version]) expect(lines.mock.calls.join()).toContain(text);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([
    ["an unknown option", ["--fake"], {}, "--fake"],
    ["a work folder inside this project", [], { WORK_DIR: join(import.meta.dirname, "data") }, "is inside this project"],
    ["a setting that is not valid", ["--fakes"], { SHIFT_HOURS: "long" }, "SHIFT_HOURS"],
    ["a step time that is not a number", ["--fakes", "--step-ms", "soon"], {}, "step-ms"],
    ["hours without a start", ["--hours", "2"], {}, "--hours needs --start"],
    ["hours that are no number", ["--start", "--hours", "two"], {}, "--hours must be"],
    ["too many hours", ["--start", "--hours", "25"], {}, "--hours must be"],
    ["a real option with fakes", ["--fakes", "--check"], {}, "--fakes"],
  ])("explains %s", async (_kind, args, env, text) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main(args, env, dir)).toBe(1);
    expect(errors.mock.calls.join()).toContain(text);
    expect(readdirSync(dir)).toEqual([]);
  });

  describe("that is set up", () => {
    let lines: string[];

    beforeEach(() => {
      lines = [];
      writeFileSync(join(dir, "repos.json"), JSON.stringify([{ repo: "owner/a" }, { repo: "owner/b" }]));
      vi.spyOn(console, "log").mockImplementation((line: unknown) => {
        lines.push(String(line));
      });
    });

    /** Runs the crew in this process until it has nothing to do, and gives its shifts. */
    async function runUntilIdle(args: string[], text: string) {
      const env = { GITHUB_TOKEN: "some-token", MODEL: "openai:some-model", OPENAI_API_KEY: "some-key", WORK_DIR: join(dir, "work") };
      const ended = main(args, env, dir);
      await vi.waitFor(() => expect(lines.join("\n")).toContain(text), { timeout: 30_000 });
      process.emit("SIGTERM", "SIGTERM");
      expect(await ended).toBe(0);
      const store = openStore(join(dir, "data"));
      const shifts = store.shifts();
      store.close();
      return shifts;
    }

    it("waits without a shift, and says how to begin one", async () => {
      expect(await runUntilIdle([], "The crew has started")).toEqual([]);
      expect(lines.join("\n")).toContain("npm run crew -- --start");
    });

    it.each([[[]], [["--start"]]])("with %j begins the shift that the dashboard asked for while the crew was down", async (args) => {
      const store = openStore(join(dir, "data"));
      store.enqueueCommand("start", { repos: ["owner/b"], hours: 1 });
      store.close();
      const shifts = await runUntilIdle(args, "Nothing to do");
      expect(shifts.map(({ repos }) => repos)).toEqual([["owner/b"]]);
      expect(lines.join("\n")).toContain("was asked for while the crew was down");
      expect(lines.join("\n")).not.toMatch(/so the crew waits|refused/);
    });

    it("begins a shift for every listed repository with --start, and only one", async () => {
      const [shift, ...none] = await runUntilIdle(["--start", "--hours", "1.5"], "Nothing to do");
      expect(none).toEqual([]);
      expect(shift?.repos).toEqual(["owner/a", "owner/b"]);
      expect(Date.parse(shift?.endsAt ?? "") - Date.parse(shift?.startedAt ?? "")).toBe(90 * 60_000);
      expect(await runUntilIdle(["--start"], "goes on, so --start begins no other")).toEqual([shift]);
    });
  });

  it("with --fakes says so, keeps to its own folders, and lets the current step finish on SIGTERM", async () => {
    const crew = startFakes();
    await crew.shows("Started scan");
    crew.child.kill("SIGTERM");
    expect(await crew.ended).toBe(0);
    expect(crew.output.text).toContain("Running with fakes: nothing here is real");
    expect(readdirSync(dir).sort(compareText)).toEqual(["data-fakes", "runs-fakes"]);
    expect(existsSync(join(dir, "data-fakes", "crew.lock"))).toBe(false);
    const steps = logText().match(/(?:Started|Finished) \w+/g);
    expect(steps).toEqual(["Started baseline", "Finished baseline", "Started scan", "Finished scan"]);
    expect(logText().trim().split("\n").every((line) => line.includes("[fake] "))).toBe(true);
  });

  it("exits at once with 130 on a second Ctrl+C", async () => {
    const crew = start("--fakes", "--step-ms", "60000");
    await crew.shows("Started baseline");
    crew.child.kill("SIGINT");
    await crew.shows("again");
    crew.child.kill("SIGINT");
    expect(await crew.ended).toBe(130);
  });

  it("refuses a second crew on the same folder", async () => {
    const first = startFakes();
    await first.shows("Started baseline");
    const second = startFakes();
    expect(await second.ended).toBe(1);
    expect(second.output.text).toContain("Another crew is already running");
    first.child.kill("SIGTERM");
    expect(await first.ended).toBe(0);
    expect(logText().match(/The shift has started/g)).toHaveLength(1);
  });
});

describe("npm run crew with --approve or --reject", () => {
  let records: Records;
  let said: string[];

  beforeEach(() => {
    records = new Records();
    said = [];
    for (const stream of ["log", "error"] as const) {
      vi.spyOn(console, stream).mockImplementation((line: unknown) => {
        said.push(String(line));
      });
    }
  });

  afterEach(() => records.close());

  /** Decides in a folder whose data is that of `records`. */
  async function decide(...args: string[]): Promise<number> {
    const folder = args.includes("--fakes") ? "data-fakes" : "data";
    symlinkSync(records.dir, join(dir, folder));
    const code = await main(args, {}, dir);
    rmSync(join(dir, folder));
    return code;
  }

  it.each([
    ["--approve", "approved", []],
    ["--reject", "rejected", []],
    ["--approve", "approved", ["--fakes"]],
  ] as const)("with %s stores that the change is %s, and the first decision stays", async (option, decision, extra) => {
    const { key } = records.unit("medium1", "medium", { state: "parked-approval" });
    expect(await decide(option, key, ...extra)).toBe(0);
    expect(records.store.decision(key)).toBe(decision);
    expect(said.join()).toContain("src/medium1.ts");

    expect(await decide("--reject", key)).toBe(1);
    expect(said.join()).toContain(`already ${decision}`);
    expect(records.store.decision(key)).toBe(decision);
  });

  it("refuses a change that does not wait for a decision, and one that does not exist", async () => {
    const { key } = records.unit("medium1", "medium", { state: "queued" });
    expect(await decide("--approve", key)).toBe(1);
    expect(said.join()).toContain("does not wait for a decision");
    expect(records.store.decision(key)).toBeUndefined();
    expect(await decide("--approve", "nothing")).toBe(1);
    expect(said.join()).toContain("no change with the key nothing");
  });

  it.each([
    ["both at once", ["--approve", "a", "--reject", "a"], "only one of"],
    ["a start", ["--approve", "a", "--start"], "only one of"],
    ["no data", ["--approve", "a"], "There is no data"],
  ])("refuses %s, and creates nothing", async (_kind, args, text) => {
    expect(await main(args, {}, dir)).toBe(1);
    expect(said.join()).toContain(text);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("npm run crew with --voice-report", () => {
  let records: Records;
  let said: string[];

  beforeEach(() => {
    records = new Records();
    said = [];
    for (const stream of ["log", "error"] as const) {
      vi.spyOn(console, stream).mockImplementation((line: unknown) => {
        said.push(String(line));
      });
    }
    vi.stubGlobal("fetch", (url: string) =>
      Promise.resolve(url.includes("discord") ? new Response("{}") : new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/wav" } })),
    );
  });

  afterEach(() => {
    records.close();
    vi.unstubAllGlobals();
  });

  async function voice(env: NodeJS.ProcessEnv, ...args: string[]): Promise<number> {
    symlinkSync(records.dir, join(dir, "data"));
    const code = await main(args, env, dir);
    rmSync(join(dir, "data"));
    return code;
  }

  it("saves the report as a voice note beside it, and says where", async () => {
    expect(await voice({ VOICE_URL: "http://127.0.0.1:3900/v1" }, "--voice-report", records.shiftId)).toBe(0);
    const file = join(dir, "runs", records.shiftId, "report-voice.wav");
    expect(existsSync(file)).toBe(true);
    expect(said.join("\n")).toContain(file);
  });

  it("says how to turn the voice on when it is off, and saves nothing", async () => {
    expect(await voice({}, "--voice-report", records.shiftId)).toBe(1);
    expect(said.join("\n")).toContain("VOICE_URL");
    expect(existsSync(join(dir, "runs"))).toBe(false);
  });

  it("with --discord-report posts the report to Discord, and says so", async () => {
    const hook = "https://discord.com/api/webhooks/1/secret";
    expect(await voice({ DISCORD_WEBHOOK_URL: hook }, "--discord-report", records.shiftId)).toBe(0);
    expect(said.join("\n")).toContain("posted to Discord, with report.md.");
    expect(said.join("\n")).not.toContain("secret");
  });

  it("with --discord-report says how to turn Discord on when it is off", async () => {
    expect(await voice({}, "--discord-report", records.shiftId)).toBe(1);
    expect(said.join("\n")).toContain("DISCORD_WEBHOOK_URL");
  });

  it.each([["--start"], ["--voice-report", "x"]])("with --discord-report is not mixed with %s", async (...other) => {
    expect(await main(["--discord-report", records.shiftId, ...other], {}, dir)).toBe(1);
    expect(said.join("\n")).toContain("--discord-report on its own");
  });

  it("is not mixed with other commands", async () => {
    expect(await main(["--voice-report", records.shiftId, "--start"], {}, dir)).toBe(1);
    expect(said.join("\n")).toContain("--voice-report");
  });
});

describe("npm run demo:pull-plug", () => {
  const pull = (...args: string[]) => spawnSync(process.execPath, [plugFile, ...args], { cwd: dir, encoding: "utf8" });

  it("kills the crew in the middle of a step, and the next start goes on there", async () => {
    const crew = start("--fakes", "--step-ms", "1500");
    await crew.shows("Started scan");
    const plug = pull("--fakes");
    expect(plug.status, `The plug wrote: ${plug.stderr}`).toBe(0);
    // On a busy machine the crew may be a step further by the time the script runs.
    const step = /Started \w+ for [^:]+/.exec(plug.stdout)?.[0] ?? "no step";
    expect(await crew.ended).toBe("SIGKILL");

    const next = startFakes();
    await next.shows("The crew was down for");
    await next.shows("(attempt 2)");
    next.child.kill("SIGTERM");
    expect(await next.ended).toBe(0);
    expect(logText()).toContain(`${step} (attempt 2)`);
    expect(logText().match(/attempt 2/g)).toHaveLength(1);
  });

  it("refuses when no crew runs, and creates nothing", () => {
    const plug = pull();
    expect(plug.status).toBe(1);
    expect(plug.stderr).toContain("No crew is running");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses when no step is running", async () => {
    const { Night, worldOf } = await import("./night.ts");
    const night = new Night(worldOf());
    let refusal: unknown;
    try {
      await night.run([async () => (refusal = await pullPlug(night.dataDir, fakeClock()).catch(String))]);
    } finally {
      night.close();
    }
    expect(refusal).toContain("not in the middle of a step");
  });

  describe("while no step is running", () => {
    let store: Store;
    let crew: ChildProcess;
    let ended: Promise<unknown>;

    /** Writes an event as the crew would. */
    function note(kind: string, message: string, pid = crew.pid): void {
      const ts = new Date().toISOString();
      store.appendEvent({ id: `${kind}:${randomUUID()}:${pid}`, ts, shiftId: "a-shift", agent: "system", kind, message });
    }

    // A process that only holds the folder. The test writes its events, so the gap lasts as long as the test wants.
    beforeEach(() => {
      store = openStore(dir);
      crew = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
      children.push(crew);
      ended = once(crew, "close");
      writeFileSync(join(dir, "crew.lock"), JSON.stringify({ pid: crew.pid, startedAt: null }));
    });

    afterEach(() => store.close());

    it("waits for the next step to start, and kills the crew in that one", async () => {
      note("crew.started", "The crew has started");
      note("step.started", "Started baseline");
      note("step.finished", "Finished baseline");
      const clock = fakeClock((waits) => {
        expect(crew.signalCode).toBeNull();
        if (waits === 3) note("step.started", "Started scan");
      });
      expect(await pullPlug(dir, clock)).toContain("Started scan");
      expect(clock.waits).toEqual([50, 50, 50]);
      await ended;
      expect(crew.signalCode).toBe("SIGKILL");
    });

    it.each<[string, () => void]>([
      ["finished its step", () => note("step.finished", "Finished baseline")],
      ["parked its step", () => note("step.parked", "Paused await_approval")],
      ["was told to stop", () => note("crew.stopped", "The crew was told to stop")],
    ])("gives up after 10 seconds on a crew that %s", async (_kind, act) => {
      note("crew.started", "The crew has started");
      note("step.started", "Started baseline");
      act();
      const clock = fakeClock();
      await expect(pullPlug(dir, clock)).rejects.toThrow("not in the middle of a step");
      expect(clock.waits).toEqual(Array.from({ length: 200 }, () => 50));
      expect(isRunning({ pid: crew.pid ?? 0, startedAt: null })).toBe(true);
    });

    it("does not take the step that an earlier crew was killed in for a running one", async () => {
      note("crew.started", "The crew has started", process.pid);
      note("step.started", "Started baseline", process.pid);
      const clock = fakeClock((waits) => {
        if (waits === 2) note("crew.started", "The crew has started");
        if (waits === 4) note("step.started", "Started baseline (attempt 2)");
      });
      expect(await pullPlug(dir, clock)).toContain("attempt 2");
      expect(clock.waits).toHaveLength(4);
    });

    it("says so when the crew ends meanwhile", async () => {
      note("crew.started", "The crew has started");
      const clock = fakeClock(async () => {
        crew.kill();
        await ended;
      });
      await expect(pullPlug(dir, clock)).rejects.toThrow("The crew has ended");
      expect(clock.waits).toEqual([50]);
      expect(crew.signalCode).toBe("SIGTERM");
    });
  });
});

/** A clock that moves only when somebody waits. `onWait` happens in each wait, and is told how many there were. */
function fakeClock(onWait: (waits: number) => unknown = () => {}) {
  const waits: number[] = [];
  const delay = async (ms: number) => {
    waits.push(ms);
    await onWait(waits.length);
  };
  return { waits, delay, now: () => waits.reduce((sum, ms) => sum + ms, 0) };
}

it("the fake data folder can be opened by others while the crew runs", async () => {
  const crew = startFakes();
  await crew.shows("Finished baseline");
  const store = openStore(join(dir, "data-fakes"));
  store.enqueueCommand("stop", {});
  await crew.shows("The shift has ended");
  expect(store.activeShift()).toBeUndefined();
  store.close();
  expect(crew.child.exitCode).toBeNull();
  crew.child.kill("SIGINT");
  expect(await crew.ended).toBe(0);
});
