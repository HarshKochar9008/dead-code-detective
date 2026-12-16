import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Store, openStore } from "@dcd/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CrewRunningError, type LockOwner, acquireLock, isRunning, lockOwner } from "../src/index.ts";

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dcd-lock-"));
  store = openStore(dir);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const file = () => join(dir, "crew.lock");
const leave = (content: string) => writeFileSync(file(), content);
const deadPid = () => spawnSync(process.execPath, ["--version"]).pid;

describe("the lock", () => {
  it("names this process, keeps others out and can be let go", () => {
    const release = acquireLock(dir, store);
    expect(lockOwner(dir)?.pid).toBe(process.pid);
    expect(readdirSync(dir).filter((name) => name.startsWith("crew.lock"))).toEqual(["crew.lock"]);
    expect(() => acquireLock(dir, store)).toThrow(new CrewRunningError());
    release();
    expect(existsSync(file())).toBe(false);
    acquireLock(dir, store)();
  });

  it.each<[string, () => string]>([
    ["a dead process", () => JSON.stringify({ pid: deadPid(), startedAt: "1" })],
    ["an earlier process whose number this one now has", () => JSON.stringify({ pid: process.pid, startedAt: "1" })],
    ["nobody, because it is damaged", () => '{"pid":'],
  ])("is taken over from %s", (_kind, content) => {
    leave(content());
    expect(lockOwner(dir)).toBeUndefined();
    const release = acquireLock(dir, store);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toMatchObject({ pid: process.pid });
    release();
  });
});

describe("whether a process still runs", () => {
  const statOf = (state: string, start: string) => {
    return `7 (a (strange) name) ${state} ${Array.from({ length: 18 }, () => "0").join(" ")} ${start} 0 0`;
  };

  /** A folder like /proc with one process in it. */
  function fakeProc(stat: string): string {
    const proc = join(dir, "proc");
    for (const name of ["self", "7"]) {
      mkdirSync(join(proc, name), { recursive: true });
      writeFileSync(join(proc, name, "stat"), stat);
    }
    return proc;
  }

  it.each<[string, boolean, string, LockOwner]>([
    ["the same start time", true, statOf("S", "123"), { pid: 7, startedAt: "123" }],
    ["another start time", false, statOf("S", "456"), { pid: 7, startedAt: "123" }],
    ["a process that only waits to be buried", false, statOf("Z", "123"), { pid: 7, startedAt: "123" }],
    ["no such process", false, statOf("S", "123"), { pid: 8, startedAt: "123" }],
  ])("with %s is %s", (_kind, expected, stat, owner) => {
    expect(isRunning(owner, fakeProc(stat))).toBe(expected);
  });

  it("is asked of the system where there is no /proc", () => {
    const none = join(dir, "nowhere");
    expect(isRunning({ pid: process.pid, startedAt: "123" }, none)).toBe(true);
    expect(isRunning({ pid: process.pid, startedAt: null })).toBe(true);
    expect(isRunning({ pid: deadPid(), startedAt: null }, none)).toBe(false);
  });

  it("is true of a live child and false once it was killed", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    const pid = child.pid ?? 0;
    expect(isRunning({ pid, startedAt: null })).toBe(true);
    child.kill("SIGKILL");
    await once(child, "close");
    expect(isRunning({ pid, startedAt: null })).toBe(false);
  });
});
