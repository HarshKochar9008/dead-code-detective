import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FindingPage, Report, Status } from "@dcd/contracts";
import { readConfig } from "@dcd/crew";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApi } from "../src/index.ts";
import { Night, worldOf } from "../../crew/test/night.ts";
import { repo } from "../../crew/test/workflow-helpers.ts";
import { HOST, PORT } from "./bench.ts";

let night: Night;
let api: FastifyInstance;

beforeEach(() => {
  night = new Night(worldOf("medium1", "low1"));
  const { store, fakes } = night;
  api = createApi({ store, config: readConfig({}), repos: () => [{ repo }], port: PORT, now: () => fakes.now() });
});

afterEach(async () => {
  await api.close();
  night.close();
});

async function post(url: string, payload: object): Promise<number> {
  const { statusCode } = await api.inject({ method: "POST", url, headers: { host: HOST }, payload });
  return statusCode;
}

async function get(url: string): Promise<unknown> {
  return (await api.inject({ url, headers: { host: HOST } })).json();
}

const nothing = () => {};

it("the crew begins, goes on with and stops what people ask for through the API", async () => {
  expect(await post("/api/shift/start", { repos: [repo], hours: 2 })).toBe(202);

  const decideAll = async () => {
    const page = FindingPage.parse(await get("/api/findings"));
    const items = page.items.toSorted((a, b) => b.symbol.localeCompare(a.symbol)); // By name: medium1, then low1.
    expect(items.map(({ symbol, unit }) => [symbol, unit?.needsDecision])).toEqual([
      ["medium1", true],
      ["low1", true],
    ]);
    const [medium, low] = items.map(({ unitKey }) => unitKey);
    expect(await post(`/api/units/${medium}/decision`, { decision: "approved" })).toBe(200);
    expect(await post(`/api/units/${low}/decision`, { decision: "rejected" })).toBe(200);
  };
  const stop = async () => expect(await post("/api/shift/stop", {})).toBe(202);
  await night.run([decideAll, stop, nothing]);

  expect(night.outcomes()).toEqual({ "src/medium1.ts": "pr-opened", "src/low1.ts": "rejected" });
  const { latestShift, shift, crew, waitingCommands } = Status.parse(await get("/api/status"));
  expect({ shift, crew, waitingCommands }).toEqual({ shift: null, crew: "down", waitingCommands: [] });
  expect(Date.parse(latestShift?.endsAt ?? "") - Date.parse(latestShift?.startedAt ?? "")).toBe(2 * 3_600_000);

  const report = Report.parse(await get(`/api/shifts/${latestShift?.id}/report`));
  expect(report.pullRequests).toMatchObject([{ symbols: ["medium1"], gate: "passed" }]);
  expect(report.kept).toMatchObject([{ symbol: "low1", by: "person" }]);
  const file = readFileSync(join(night.runsDir, report.shiftId, "report.md"), "utf8");
  expect(file).toContain("## Pull requests: 1");
  expect(file).toContain("## Kept: 1");
});
