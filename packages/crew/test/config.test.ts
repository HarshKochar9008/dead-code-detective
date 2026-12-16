import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/index.ts";

const defaults = { shiftHours: 7, maxModelCalls: 400, maxTirionRuns: 40, maxOpenPrs: 10 };

describe("the settings", () => {
  it("have the defaults that .env.example shows", () => {
    const example = parseEnv(readFileSync(new URL("../../../.env.example", import.meta.url), "utf8"));
    expect(readConfig({})).toEqual(defaults);
    expect(readConfig({ ...example })).toEqual(defaults);
    expect(readConfig({ SHIFT_HOURS: " ", MAX_OPEN_PRS: "" })).toEqual(defaults);
  });

  it("come from the environment", () => {
    const env = { SHIFT_HOURS: "0.5", MAX_MODEL_CALLS: "0", MAX_TIRION_RUNS: "3", MAX_OPEN_PRS: "2" };
    expect(readConfig(env)).toEqual({ shiftHours: 0.5, maxModelCalls: 0, maxTirionRuns: 3, maxOpenPrs: 2 });
  });

  it.each([
    ["SHIFT_HOURS", "0"],
    ["SHIFT_HOURS", "25"],
    ["MAX_MODEL_CALLS", "many"],
    ["MAX_TIRION_RUNS", "-1"],
    ["MAX_OPEN_PRS", "1.5"],
  ])("are refused by name when %s is %s", (name, value) => {
    expect(() => readConfig({ [name]: value })).toThrow(name);
  });
});
