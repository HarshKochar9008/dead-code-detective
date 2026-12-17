import { InfraError } from "@dcd/integrations";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { BudgetError, defineJob, threadId } from "../src/index.ts";
import { type Crew, commit, openCrew } from "./workflow-helpers.ts";

const Input = z.strictObject({ n: z.number() });
const State = z.strictObject({ first: z.number().exactOptional(), second: z.number().exactOptional() });

let crew: Crew;
let statuses: string[];
let recorded: unknown[];

beforeEach(async () => {
  crew = await openCrew();
  statuses = [];
  recorded = [];
});

afterEach(() => crew.close());

/** Two steps and a record, where the second step does one operation. */
function job(operation: () => unknown) {
  return defineJob(crew.deps, {
    kind: "survey",
    input: Input,
    state: State,
    steps: [
      ["one", ({ input }) => ({ first: input.n })],
      [
        "two",
        async ({ state, attempt }) => {
          await attempt(operation);
          return { second: (state.first ?? 0) + 1 };
        },
      ],
    ],
    onStatus: ({ status, reason }) => statuses.push(reason ? `${status}: ${reason}` : status),
    record: ({ state, ending }) => {
      recorded.push({ ...state, ...ending });
      return { outcome: ending?.outcome ?? "fine" };
    },
  });
}

const run = (operation: () => unknown, wake?: boolean) => crew.run(job(operation), { n: 1 }, wake);
const waits = () => crew.fakes.calls("delay").map(({ args }) => Number(args[0]));

/** An operation that fails with InfraError the first `times` times. */
function flaky(times: number) {
  const operation = () => {
    operation.calls++;
    if (operation.calls <= times) throw new InfraError("rate limit");
  };
  operation.calls = 0;
  return operation;
}

describe("a step", () => {
  it("sees the input and what earlier steps gave", async () => {
    expect(await run(() => {})).toBe("finished");
    expect(recorded).toEqual([{ first: 1, second: 2 }]);
    expect(statuses).toEqual(["working", "working", "working"]);
  });

  it("is tried three times, after 2 and 8 seconds", async () => {
    expect(await run(flaky(2))).toBe("finished");
    expect(waits()).toEqual([2_000, 8_000]);
    expect(recorded).toEqual([{ first: 1, second: 2 }]);
  });

  it("parks its job as blocked after the third failure, and goes on from there once woken", async () => {
    const operation = flaky(3);
    expect(await run(operation)).toBe("parked-blocked");
    expect(operation.calls).toBe(3);
    expect(statuses.at(-1)).toBe("parked-blocked: rate limit");
    expect(recorded).toEqual([]);

    expect(await run(operation, true)).toBe("finished");
    expect(operation.calls).toBe(4);
    expect(crew.steps()).toEqual(["one", "two", "two", "record"]);
    expect(recorded).toEqual([{ first: 1, second: 2 }]);
  });

  it("gets three more attempts after one wake, then ends the job as blocked", async () => {
    const operation = flaky(99);
    await run(operation);
    expect(await run(operation, true)).toBe("finished");
    expect(operation.calls).toBe(6);
    expect(recorded).toEqual([{ first: 1, outcome: "blocked", reason: "rate limit" }]);
    expect(crew.steps()).toEqual(["one", "two", "two", "record"]);
    expect(statuses.filter((status) => status.startsWith("parked"))).toHaveLength(1);
  });

  it("waits for a budget as often as it has to, and the job never ends because of it", async () => {
    let left = 0;
    const operation = () => {
      if (left === 0) throw new BudgetError("none left");
    };
    expect(await run(operation)).toBe("parked-blocked");
    expect(statuses.at(-1)).toBe("parked-blocked: none left");
    expect(await run(operation, true)).toBe("parked-blocked");
    expect(await run(operation, true)).toBe("parked-blocked");
    expect(waits()).toEqual([]);
    left = 1;
    expect(await run(operation, true)).toBe("finished");
    expect(recorded).toEqual([{ first: 1, second: 2 }]);
  });

  it("that throws anything else ends the job as an error, without another attempt", async () => {
    const operation = () => {
      throw new TypeError("no such thing");
    };
    expect(await run(operation)).toBe("finished");
    expect(recorded).toEqual([{ first: 1, outcome: "error", reason: "no such thing" }]);
    expect(waits()).toEqual([]);
  });

  it("keeps a reason for a thrown value that is not an error", async () => {
    const thrown: unknown = "just text";
    const operation = () => {
      throw thrown;
    };
    expect(await run(operation)).toBe("finished");
    expect(recorded).toEqual([{ first: 1, outcome: "error", reason: "just text" }]);
  });

  it("given an input it does not know finishes without doing anything", async () => {
    expect(await crew.run(job(() => {}), { other: true })).toBe("finished");
    expect(crew.steps()).toEqual(["one", "record"]);
    expect(recorded).toEqual([]);
  });
});

describe("a watcher", () => {
  let seen: unknown[][];

  beforeEach(() => {
    seen = [];
    crew.deps.watcher = {
      started: (...args) => seen.push(["started", ...args]),
      finished: (...args) => seen.push(["finished", ...args]),
      parked: (...args) => seen.push(["parked", ...args]),
    };
  });

  it("is told about each step, what it gave and which one is next", async () => {
    await run(() => {});
    expect(seen).toEqual([
      ["started", "one"],
      ["finished", "one", { data: { first: 1 } }, "two"],
      ["started", "two"],
      ["finished", "two", { data: { second: 2 } }, "record"],
      ["started", "record"],
      ["finished", "record", { outcome: "fine" }, undefined],
    ]);
  });

  it("is told that a step parked instead of finishing, and that an ending leads to record", async () => {
    await run(flaky(99));
    expect(seen.slice(2)).toEqual([
      ["started", "two"],
      ["parked", "two", "blocked", "rate limit"],
    ]);
    await run(flaky(99), true);
    expect(seen.slice(4, 6)).toEqual([
      ["started", "two"],
      ["finished", "two", { data: {}, ending: { outcome: "blocked", reason: "rate limit" } }, "record"],
    ]);
  });
});

describe("threadId", () => {
  it("names the workflow, the repository with its slash, the commit and the key", () => {
    expect(threadId("survey", "owner/a", commit)).toBe(`survey:owner/a@${commit}`);
    expect(threadId("cleanup", "owner/a", commit, "u1")).toBe(`cleanup:owner/a@${commit}:u1`);
  });
});
