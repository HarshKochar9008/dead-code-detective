import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfraError, clearHome, exec } from "../src/index.ts";
import { isRunning, tempDir } from "./helpers.ts";

const node = process.execPath;
const PRINT_ENV = "process.stdout.write(JSON.stringify(process.env))";
const withoutPackages = (path = "") => path.split(":").filter((each) => !each.includes("node_modules")).join(":");

let dir: string;
let home: string;
let remove: () => void;
const started: number[] = [];

beforeEach(() => {
  ({ dir, remove } = tempDir());
  home = join(dir, "home");
  mkdirSync(home);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const pid of started.splice(0)) if (isRunning(pid)) process.kill(pid, "SIGKILL");
  remove();
});

const run = (cmd: string, args: string[], more: { timeoutMs?: number; signal?: AbortSignal } = {}) =>
  exec(cmd, args, { cwd: dir, timeoutMs: 20_000, env: { HOME: home }, ...more });
const sh = (script: string, more: { timeoutMs?: number; signal?: AbortSignal } = {}) => run("sh", ["-c", script], more);

/** The process number that a command printed first. */
function pidIn(out: string): number {
  const pid = Number.parseInt(out, 10);
  expect(pid).toBeGreaterThan(1);
  started.push(pid);
  return pid;
}

const expectDead = (pid: number) => vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 5_000 });

describe("what a child sees", () => {
  it("is PATH, HOME and CI, and none of our tokens", async () => {
    vi.stubEnv("GITHUB_TOKEN", "secret");
    vi.stubEnv("ANTHROPIC_API_KEY", "secret");
    const { out } = await run(node, ["-e", PRINT_ENV]);
    expect(JSON.parse(out)).toEqual({ PATH: withoutPackages(process.env.PATH), HOME: home, CI: "1" });
  });

  it("is also what the caller passes", async () => {
    const env = { HOME: home, EXTRA: "yes" };
    const { out } = await exec(node, ["-e", PRINT_ENV], { cwd: dir, timeoutMs: 20_000, env });
    expect(JSON.parse(out)).toEqual({ PATH: withoutPackages(process.env.PATH), HOME: home, CI: "1", EXTRA: "yes" });
  });

  it("does not have the programs of this project's packages on PATH", async () => {
    const path = process.env.PATH ?? "";
    vi.stubEnv("PATH", `/x/node_modules/.bin:${path}:/y/node_modules/npm/node-gyp-bin`);
    const { out } = await run(node, ["-e", PRINT_ENV]);
    expect((JSON.parse(out) as { PATH: string }).PATH).toBe(withoutPackages(path));
  });
});

describe("the result", () => {
  it("has the exit code and both outputs in the order they came", async () => {
    const result = await sh("echo one; sleep 0.2; echo two >&2; sleep 0.2; echo three; exit 3");
    expect(result).toEqual({ code: 3, out: "one\ntwo\nthree\n", timedOut: false });
  });

  it("has the code a shell would give when a signal ended the child", async () => {
    expect((await sh("kill -KILL $$")).code).toBe(137);
  });

  it("passes arguments as they are, without a shell", async () => {
    const hostile = "$(touch owned); `touch owned` && touch owned";
    const { out } = await run(node, ["-e", "process.stdout.write(process.argv[1])", hostile]);
    expect(out).toBe(hostile);
    expect(existsSync(join(dir, "owned"))).toBe(false);
  });

  it("reads what the caller gives it, or nothing, and need not read it", async () => {
    const stdin = "é`$(x)\n".repeat(50_000);
    const options = { cwd: dir, timeoutMs: 20_000, env: { HOME: home } };
    expect((await exec("wc", ["-c"], { ...options, stdin })).out.trim()).toBe(String(Buffer.byteLength(stdin)));
    expect((await sh("cat; echo done")).out).toBe("done\n");
    expect((await exec("true", [], { ...options, stdin })).code).toBe(0);
  });

  it("keeps only the end of a very long output", async () => {
    const { out } = await run(node, ["-e", "process.stdout.write('é'.repeat(3_000_000) + 'the end')"]);
    expect(out).toHaveLength(200_000);
    expect(out.endsWith("ééthe end")).toBe(true);
    expect(out).not.toContain("\uFFFD");
  });
});

describe("a command that cannot start", () => {
  it("is a readable error for a missing program", async () => {
    const error: unknown = await run("no-such-program", []).catch((thrown: unknown) => thrown);
    expect(error).toEqual(new Error("Could not run no-such-program: it is not installed or not on PATH"));
    expect(error).not.toBeInstanceOf(InfraError);
  });

  it("is a readable error for a missing folder", async () => {
    const cwd = join(dir, "gone");
    await expect(exec("sh", [], { cwd, timeoutMs: 1_000, env: { HOME: home } })).rejects.toThrow(
      `Could not run sh: the folder ${cwd} does not exist`,
    );
  });

  it("is a readable error for a file that is not a program", async () => {
    writeFileSync(join(dir, "plain"), "text");
    await expect(run(join(dir, "plain"), [])).rejects.toThrow(/Could not run .*plain: .*EACCES/);
  });
});

describe("stopping", () => {
  it("ends a hanging command and its grandchildren at the timeout", async () => {
    const result = await sh("sleep 60 & echo $!; wait", { timeoutMs: 500 });
    expect(result.timedOut).toBe(true);
    expect(result.code).toBe(143);
    await expectDead(pidIn(result.out));
  });

  it("kills what ignores SIGTERM after 5 seconds", async () => {
    const before = performance.now();
    const result = await sh('trap "" TERM; sleep 60 & echo $!; wait', { timeoutMs: 500 });
    expect(performance.now() - before).toBeGreaterThan(5_400);
    expect(result).toMatchObject({ code: 137, timedOut: true });
    await expectDead(pidIn(result.out));
  });

  it("ends the command when the caller aborts, which is not a result", async () => {
    const controller = new AbortController();
    const pidFile = join(dir, "pid");
    const running = sh(`sleep 60 & echo $! > ${pidFile}.tmp; mv ${pidFile}.tmp ${pidFile}; wait`, {
      signal: controller.signal,
    });
    const rejected = expect(running).rejects.toThrow(new InfraError("sh was stopped before it finished"));
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 5_000 });
    controller.abort();
    await rejected;
    await expectDead(pidIn((await run("cat", [pidFile])).out));
  });

  it("does not start a command after the caller aborted", async () => {
    await expect(sh("touch started", { signal: AbortSignal.abort() })).rejects.toThrow(InfraError);
    expect(existsSync(join(dir, "started"))).toBe(false);
  });

  it("ends the command when our own process exits", async () => {
    const module = join(import.meta.dirname, "..", "src", "exec.ts");
    const pidFile = join(dir, "pid");
    const script = `
      import { existsSync } from "node:fs";
      import { exec } from ${JSON.stringify(module)};
      void exec("sh", ["-c", "echo $$ > pid.tmp; mv pid.tmp pid; exec sleep 60"], { cwd: ".", timeoutMs: 60_000, env: { HOME: "." } });
      setInterval(() => existsSync("pid") && process.exit(0), 20);`;
    const parent = spawn(node, ["--input-type=module", "-e", script], { cwd: dir, stdio: "ignore" });
    await new Promise((resolve) => parent.on("exit", resolve));
    await expectDead(pidIn((await run("cat", [pidFile])).out));
  });
});

describe("a grandchild that outlives the child", () => {
  it("is ended with it", async () => {
    const { code, out } = await sh("sleep 60 & echo $!");
    expect(code).toBe(0);
    await expectDead(pidIn(out));
  });

  // It left the process group, so only its home folder still tells that it is ours.
  const ESCAPE = `
    const { pid } = require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "inherit" });
    console.log(pid);
    process.exit(0);`;

  it("does not keep us waiting when it left the group and holds the output open", async () => {
    const before = performance.now();
    const { code, out } = await run(node, ["-e", ESCAPE]);
    expect(code).toBe(0);
    expect(performance.now() - before).toBeLessThan(10_000);
    const pid = pidIn(out);
    expect(isRunning(pid)).toBe(true);

    await clearHome(home);
    expect(isRunning(pid)).toBe(false);
    expect(existsSync(home)).toBe(false);
  });
});
