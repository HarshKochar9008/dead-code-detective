import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UnitRow } from "@dcd/contracts";
import { type Store, createEventLog, openStore } from "@dcd/store";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readConfig } from "../src/index.ts";
import { Journal } from "../src/journal.ts";
import { Limits } from "../src/limits.ts";
import { StepLog } from "../src/step-log.ts";
import { toWork } from "../src/work.ts";
import { commit, makeUnit, repo, time } from "./workflow-helpers.ts";

let dir: string;
let store: Store;
let journal: Journal;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dcd-limits-"));
  store = openStore(dir);
  journal = new Journal({ store, log: createEventLog(store, join(dir, "runs")), now: () => new Date(time) });
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const work = (confidence: "high" | "medium") => toWork("cleanup", makeUnit(confidence), "interrupted", "open_pr");

function saveUnit(confidence: "high" | "medium", state: UnitRow["state"]): UnitRow {
  const { findings, ...unit } = makeUnit(confidence);
  const row = { ...unit, findingKeys: findings.map(({ key }) => key), state, updatedAt: time };
  store.upsertUnit(row);
  return row;
}

it("counts a pull request that may have been opened just before a kill, and lets its own unit adopt it", () => {
  const limits = new Limits(store, journal, { ...readConfig({}), maxOpenPrs: 1 });
  const unit = saveUnit("high", "working");
  expect(limits.hold(work("medium"), "open_pr")).toBeUndefined();

  new StepLog(journal, store, work("high")).started("open_pr");
  expect(limits.hold(work("high"), "open_pr")).toBeUndefined();
  expect(limits.hold(work("medium"), "open_pr")).toContain("1 open");

  const pr = { repo, number: 1, url: "https://github.com/owner/a/pull/1", unitKey: unit.key, branch: `x-${commit}` };
  store.upsertPr({ ...pr, state: "open", draft: true, gate: "pending", updatedAt: time });
  expect(limits.hold(work("medium"), "freshness")).toContain("1 open");
  store.upsertPr({ ...pr, state: "merged", draft: false, gate: "passed", updatedAt: time });
  expect(limits.hold(work("medium"), "open_pr")).toBeUndefined();
});
