import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Store, createEventLog, openStore } from "@dcd/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Journal } from "../src/journal.ts";
import type { Limits } from "../src/limits.ts";
import type { Jobs } from "../src/index.ts";
import { Queue } from "../src/queue.ts";
import type { Work } from "../src/work.ts";
import { commit, repo, time } from "./workflow-helpers.ts";

const key = "c".repeat(12);
const work: Work = {
  kind: "cleanup",
  threadId: `cleanup:${repo}@${commit}:${key}`,
  repo,
  commit,
  key,
  input: {},
  state: "interrupted",
  nextStep: "patch",
  subject: "src/a.ts",
  symbols: ["foo"],
};

let dir: string;
let store: Store;
let queue: Queue;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dcd-queue-"));
  store = openStore(dir);
  const journal = new Journal({ store, log: createEventLog(store, join(dir, "runs"), {}), now: () => new Date(time) });
  queue = new Queue({ store, jobs: {} as Jobs, limits: {} as Limits, journal });
  store.upsertUnit({ key, repo, commit, path: "src/a.ts", confidence: "high", findingKeys: [], state: "working", updatedAt: time });
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a failed job", () => {
  it("is recorded, and its unit is done", () => {
    queue.fail(work, "a bug");
    expect(store.event(`${work.threadId}:failed`)).toBeDefined();
    expect(store.unit(key)).toMatchObject({ state: "done", outcome: "error", reason: "a bug" });
  });

  it("killed while it is recorded leaves nothing half done, so it is run again", () => {
    vi.spyOn(store, "upsertUnit").mockImplementationOnce(() => {
      throw new Error("killed");
    });
    expect(() => queue.fail(work, "a bug")).toThrow("killed");
    // Not marked failed, so the next start runs it again, and the unit is not left looking done or stuck as failed.
    expect(store.event(`${work.threadId}:failed`)).toBeUndefined();
    expect(store.unit(key)?.state).toBe("working");
    queue.fail(work, "a bug");
    expect(store.unit(key)).toMatchObject({ state: "done", outcome: "error" });
  });

  it("that cannot be recorded leaves no line in the log files, so they agree with the store while the crew goes on", () => {
    vi.spyOn(store, "upsertUnit").mockImplementationOnce(() => {
      throw new Error("a bug");
    });
    expect(() => queue.fail(work, "a bug")).toThrow("a bug");
    for (const name of ["log.txt", "log.jsonl"]) {
      const path = join(dir, "runs", "no-shift", name);
      expect(existsSync(path) ? readFileSync(path, "utf8") : "").not.toContain("left out");
    }
  });
});
