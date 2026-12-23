import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { compareText } from "@dcd/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildReport, readConfig } from "../src/index.ts";
import { MINUTE_MS, Night, worldOf } from "./night.ts";
import { repo } from "./workflow-helpers.ts";

const nothing = () => {};
const shortShift = { config: { shiftHours: 1 } };

let night: Night;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  night.close();
});

function folder(index = -1): string {
  return join(night.runsDir, night.store.shifts().at(index)?.id ?? "no-shift");
}

const report = (index = -1) => readFileSync(join(folder(index), "report.md"), "utf8");
const heading = (text: string) => report().split("\n").find((line) => line.startsWith(`## ${text}`));

/** Enough waits of 10 minutes for a shift of one hour to end. */
const untilTheEnd = () => Array.from({ length: 8 }, () => nothing);

describe("report.md", () => {
  it("is written at the end of the shift, and every number in it is a count from the store", async () => {
    night = new Night(worldOf("high1", "medium1", "low1", "kept1"));
    night.start();
    await night.run([() => expect(existsSync(join(folder(), "report.md"))).toBe(false), ...untilTheEnd()], shortShift);

    const { store } = night;
    const [shift] = store.shifts();
    const { counts, decisions, pullRequests, kept, night: went } = buildReport(store, shift?.id ?? "", {
      config: readConfig({}),
      now: night.fakes.now(),
    });
    expect(counts.found).toBe(store.findings().length);
    expect(counts.dead).toBe(store.findings({ status: "dead" }).length);
    expect(kept).toHaveLength(store.findings({ status: "kept" }).length);
    expect(decisions).toHaveLength(store.units({ state: "parked-approval" }).length);
    expect(pullRequests).toHaveLength(store.prs().length);
    expect(went.use.model.used).toBe(store.use(shift?.id ?? "", "model"));
    expect(went.use.tirion.used).toBe(store.use(shift?.id ?? "", "tirion"));
    expect([decisions.length, pullRequests.length, kept.length]).toEqual([2, 1, 1]);

    expect(heading("Needs your decision")).toBe("## Needs your decision: 2");
    expect(heading("Pull requests")).toBe("## Pull requests: 1");
    expect(heading("Kept")).toBe("## Kept: 1");
    expect(report()).not.toContain("still under way");
    expect(readdirSync(folder()).toSorted(compareText)).toEqual(["log.jsonl", "log.txt", "report.md"]);
  });

  it("is written again after a restart, with the interruption", async () => {
    night = new Night(worldOf("high1"));
    night.start();
    await night.run();
    await night.fakes.delay(4 * MINUTE_MS);
    await night.run();
    expect(report()).toContain("still under way");
    expect(report()).toContain("Interruptions: 1, 4 min 0 s in all");
    expect(report()).toContain("a person stopped the crew");
  });

  it("is written again when a decision is made or a pull request changes after the shift", async () => {
    night = new Night(worldOf("medium1"));
    night.start();
    await night.run(untilTheEnd(), shortShift);
    expect(heading("Needs your decision")).toBe("## Needs your decision: 1");

    await night.run([() => night.decide("approved"), nothing], shortShift);
    // Nothing waits any more, so the section is left out.
    expect(heading("Needs your decision")).toBeUndefined();
    expect(report()).toContain("ready for review, SonarQube passed");

    await night.run([() => night.fakes.setPrState(repo, 1, "merged"), nothing, nothing], shortShift);
    expect(report()).toContain("merged, SonarQube passed");
    expect(heading("The night")).toBeDefined();
  });

  it("is not written again when nothing has changed", async () => {
    night = new Night(worldOf());
    night.start();
    await night.run(untilTheEnd(), shortShift);
    let before = "";
    await night.run([() => (before = report()), nothing, nothing], shortShift);
    expect(report()).toBe(before);
  });

  it("is finished for a shift that the next one replaces", async () => {
    night = new Night(worldOf("high1"));
    night.start();
    await night.run([], shortShift);
    await night.fakes.delay(90 * MINUTE_MS);
    night.start();
    await night.run([nothing], shortShift);
    expect(night.store.shifts()).toHaveLength(2);
    expect(report(0)).not.toContain("still under way");
  });

  it("is marked as fake, and holds no secret", async () => {
    vi.stubEnv("GITHUB_TOKEN", "a-very-secret-token");
    night = new Night(worldOf("high1"));
    night.fakes.fail("patch", { kind: "refused", message: "refused a-very-secret-token" });
    night.start();
    await night.run(untilTheEnd(), { ...shortShift, label: "fake" });
    expect(report()).toMatch(/^# FAKE morning report/);
    expect(report()).toContain("refused [redacted]");
    expect(report()).not.toContain("a-very-secret-token");
  });

  it("that cannot be written stops neither the crew nor the end of the shift", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(nothing);
    night = new Night(worldOf("high1"));
    night.start();
    await night.run([() => mkdirSync(join(folder(), "report.md", "in-the-way"), { recursive: true }), ...untilTheEnd()], shortShift);
    expect(errors.mock.calls.join()).toContain("The report could not be written");
    expect(night.events("shift.ended")).toHaveLength(1);

    rmSync(join(folder(), "report.md"), { recursive: true });
    await night.run([nothing], shortShift);
    expect(report()).toContain("# Morning report");
  });
});
