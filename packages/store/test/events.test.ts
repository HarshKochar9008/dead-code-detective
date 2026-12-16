import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ActivityEvent } from "@dcd/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Store, createEventLog, openStore } from "../src/index.ts";
import { makeTempDir, removeDir, time } from "./helpers.ts";

let dir: string;
let runsDir: string;
let store: Store;

beforeEach(() => {
  dir = makeTempDir();
  runsDir = join(dir, "runs");
  store = openStore(join(dir, "data"));
});

afterEach(() => {
  store.close();
  removeDir(dir);
});

function event(id: string, extra: Partial<ActivityEvent> = {}): ActivityEvent {
  return { id, ts: time, shiftId: "s1", agent: "scout", kind: "scan", message: `event ${id}`, ...extra };
}

function openLog(env: NodeJS.ProcessEnv = {}) {
  return createEventLog(store, runsDir, env);
}

function file(name: string, shiftId = "s1"): string {
  return join(runsDir, shiftId, name);
}

/** The lines of a file, after checking that the last one is complete. */
function readLines(path: string): string[] {
  const text = readFileSync(path, "utf8");
  expect(text.endsWith("\n")).toBe(true);
  return text.slice(0, -1).split("\n");
}

function readEvents(shiftId = "s1"): unknown[] {
  return readLines(file("log.jsonl", shiftId)).map((line) => JSON.parse(line) as unknown);
}

describe("emit", () => {
  it("stores and writes an event once, however often it is emitted", () => {
    const log = openLog();
    log.emit(event("e1"));
    log.emit(event("e1"));
    expect(store.events("s1")).toEqual([event("e1")]);
    expect(readEvents()).toEqual([event("e1")]);
    expect(readLines(file("log.txt"))).toHaveLength(1);
    expect(readLines(file("log.txt"))[0]).toMatch(/^\d{4}-\d\d-\d\dT.*Z {2}scout /);
  });

  it("lines up the text log and shows the repository, or a dash", () => {
    const log = openLog();
    log.emit(event("e1", { repo: "owner/a" }));
    log.emit(event("e2", { agent: "archaeologist" }));
    expect(readLines(file("log.txt"))).toEqual([
      `${time}  scout         owner/a event e1`,
      `${time}  archaeologist - event e2`,
    ]);
  });

  it("keeps one line per event when the message has line breaks and control characters", () => {
    const message = "one\r\ntwo\n\nthree\t\u001b[31mred\u0000\u0085\u2028end";
    openLog().emit(event("e1", { message }));
    expect(readLines(file("log.txt"))).toEqual([`${time}  scout         - one two three [31mred end`]);
    expect(readEvents()).toEqual([event("e1", { message })]);
  });

  it("writes each shift to its own folder, in database order", () => {
    const log = openLog();
    log.emit(event("b"));
    log.emit(event("x", { shiftId: "s2" }));
    log.emit(event("a"));
    expect(readEvents()).toEqual(store.events("s1"));
    expect(readEvents()).toEqual([event("b"), event("a")]);
    expect(readEvents("s2")).toEqual(store.events("s2"));
  });

  it.each(["", ".", "..", "../s1", "a/b", "a\\b", "/tmp/s1", "a b", "s1\n", "s1\0"])(
    "rejects shift id %j and leaves nothing behind",
    (shiftId) => {
      const log = openLog();
      expect(() => log.emit(event("e1", { shiftId }))).toThrow(/shiftId/);
      expect(store.eventsAfter(0, 10)).toEqual([]);
      expect(readdirSync(dir)).toEqual(["data"]);
    },
  );

  it("stores nothing when the shift folder cannot be made", () => {
    const log = openLog();
    expect(() => log.emit(event("e1", { shiftId: "s".repeat(300) }))).toThrow(/ENAMETOOLONG/);
    expect(store.eventsAfter(0, 10)).toEqual([]);
  });
});

describe("redaction", () => {
  const env = {
    GITHUB_TOKEN: "ghp_secret",
    SONAR_TOKEN: "sonar$&secret",
    ANTHROPIC_API_KEY: "ghp_secret_longer",
    WEBHOOK_SECRET: "line one\nline two",
    SHORT_KEY: "scan",
    EMPTY_TOKEN: "",
    MISSING_TOKEN: undefined,
    MODEL: "vendor:model",
  };

  function everythingStored(): string {
    return JSON.stringify(store.events("s1")) + readFileSync(file("log.jsonl"), "utf8") + readFileSync(file("log.txt"), "utf8");
  }

  it("replaces every secret value, the longer of two overlapping ones first", () => {
    const message = `${Object.values(env).join(" | ")} | ghp_secret`;
    openLog(env).emit(event("e1", { message }));
    expect(store.events("s1")[0]?.message).toBe(
      "[redacted] | [redacted] | [redacted] | [redacted] | scan |  |  | vendor:model | [redacted]",
    );
    expect(everythingStored()).not.toMatch(/ghp_|sonar\$|line one/);
  });

  it("covers every text field", () => {
    const secret = env.GITHUB_TOKEN;
    openLog(env).emit(
      event(`id-${secret}`, { repo: secret, kind: secret, message: secret, ref: secret, threadId: `t:${secret}` }),
    );
    expect(store.events("s1")).toEqual([
      event("id-[redacted]", {
        repo: "[redacted]",
        kind: "[redacted]",
        message: "[redacted]",
        ref: "[redacted]",
        threadId: "t:[redacted]",
      }),
    ]);
    expect(everythingStored()).not.toContain(secret);
  });

  it("reads the process environment by default", () => {
    process.env["DCD_TEST_TOKEN"] = "from-process-env";
    try {
      createEventLog(store, runsDir).emit(event("e1", { message: "got from-process-env" }));
    } finally {
      delete process.env["DCD_TEST_TOKEN"];
    }
    expect(store.events("s1")[0]?.message).toBe("got [redacted]");
  });
});

describe("repair on creation", () => {
  const ids = ["e1", "e2", "e3"];
  const names = ["log.jsonl", "log.txt"];

  function emitAll(): Record<string, string> {
    const log = openLog();
    for (const id of ids) log.emit(event(id));
    return Object.fromEntries(names.map((name) => [name, readFileSync(file(name), "utf8")]));
  }

  const damage: [string, (text: string) => string][] = [
    ["lost its last line", (text) => text.split("\n").slice(0, 2).join("\n") + "\n"],
    ["has a torn last line", (text) => text.slice(0, -10)],
    ["lost only the last line break", (text) => text.slice(0, -1)],
    ["lost a line in the middle", (text) => text.split("\n").toSpliced(1, 1).join("\n")],
    ["has a line too many", (text) => `${text}{"id":"e9"}\n`],
    ["has a torn line joined to the next", (text) => text.replace(/.{10}\n/, "")],
    ["ends in null characters", (text) => text.slice(0, -10) + "\0".repeat(10)],
    ["is empty", () => ""],
  ];

  describe.each(names)("%s", (name) => {
    it.each(damage)("is restored when it %s", (_what, change) => {
      const before = emitAll();
      const damaged = change(before[name] ?? "");
      expect(damaged).not.toBe(before[name]);
      writeFileSync(file(name), damaged);

      const log = openLog();
      for (const each of names) expect(readFileSync(file(each), "utf8")).toBe(before[each]);
      log.emit(event("e4"));
      expect(readEvents()).toEqual([...ids, "e4"].map((id) => event(id)));
      expect(readLines(file("log.txt"))).toHaveLength(4);
    });

    it("is restored when it is missing", () => {
      const before = emitAll();
      rmSync(file(name));
      openLog();
      expect(readFileSync(file(name), "utf8")).toBe(before[name]);
    });
  });

  it("writes an event that was stored just before a crash", () => {
    emitAll();
    store.appendEvent(event("e4"));
    store.appendEvent(event("x1", { shiftId: "s2" }));
    openLog();
    expect(readEvents()).toEqual(store.events("s1"));
    expect(readLines(file("log.txt"))).toHaveLength(4);
    expect(readEvents("s2")).toEqual([event("x1", { shiftId: "s2" })]);
  });

  it("leaves complete files and the folders of unknown shifts alone", () => {
    const before = emitAll();
    mkdirSync(join(runsDir, "old"));
    writeFileSync(file("log.jsonl", "old"), "torn");
    openLog();
    for (const name of names) expect(readFileSync(file(name), "utf8")).toBe(before[name]);
    expect(readFileSync(file("log.jsonl", "old"), "utf8")).toBe("torn");
  });

  it("creates nothing when there are no events", () => {
    openLog();
    expect(existsSync(runsDir)).toBe(false);
  });
});
