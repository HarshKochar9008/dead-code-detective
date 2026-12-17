import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { CleanerConfig } from "@dcd/integrations";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/index.ts";

const defaults = {
  shiftHours: 7,
  maxModelCalls: 400,
  maxTirionRuns: 40,
  maxOpenPrs: 10,
  tirionBin: "tirion",
  tirionTimeoutS: 600,
  maxTirionRequests: 25,
  crewEmail: "noreply@dead-code-detective.invalid",
  sonarHost: "https://sonarcloud.io",
};

describe("the settings", () => {
  it("have the defaults that .env.example shows", () => {
    const example = parseEnv(readFileSync(new URL("../../../.env.example", import.meta.url), "utf8"));
    expect(readConfig({})).toEqual(defaults);
    expect(readConfig({ ...example })).toEqual(defaults);
    expect(readConfig({ SHIFT_HOURS: " ", MAX_OPEN_PRS: "" })).toEqual(defaults);
  });

  it("come from the environment", () => {
    const env = { SHIFT_HOURS: "0.5", MAX_MODEL_CALLS: "0", MAX_TIRION_RUNS: "3", MAX_OPEN_PRS: "2" };
    const limits = { shiftHours: 0.5, maxModelCalls: 0, maxTirionRuns: 3, maxOpenPrs: 2 };
    expect(readConfig(env)).toEqual({ ...defaults, ...limits });
  });

  it("include the SonarQube server", () => {
    expect(readConfig({ SONAR_HOST: "http://localhost:9000" }).sonarHost).toBe("http://localhost:9000");
  });

  it("include those of the Cleaner", () => {
    const env = {
      TIRION_BIN: "/opt/tirion",
      CLEANER_TIMEOUT_S: "90",
      CLEANER_MAX_REQUESTS: "5",
      CREW_EMAIL: "crew@example.com",
    };
    const cleaner: CleanerConfig = readConfig(env);
    expect(cleaner).toMatchObject({
      tirionBin: "/opt/tirion",
      tirionTimeoutS: 90,
      maxTirionRequests: 5,
      crewEmail: "crew@example.com",
    });
  });

  it.each([
    ["SHIFT_HOURS", "0"],
    ["SHIFT_HOURS", "25"],
    ["MAX_MODEL_CALLS", "many"],
    ["MAX_TIRION_RUNS", "-1"],
    ["MAX_OPEN_PRS", "1.5"],
    ["TIRION_BIN", "./tirion"],
    ["SONAR_HOST", "sonarcloud.io"],
    ["SONAR_HOST", "file:///etc"],
    ["CLEANER_TIMEOUT_S", "0"],
    ["CLEANER_MAX_REQUESTS", "0"],
    ["CREW_EMAIL", "nobody"],
  ])("are refused by name when %s is %s", (name, value) => {
    expect(() => readConfig({ [name]: value })).toThrow(name);
  });
});
