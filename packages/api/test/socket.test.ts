import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { type IncomingMessage, get } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActivityEvent } from "@dcd/contracts";
import { createRedactor } from "@dcd/store";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiOptions, main, startApi } from "../src/index.ts";
import { Bench } from "./bench.ts";

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

let bench: Bench;
let api: FastifyInstance | undefined;
let port: number;

beforeEach(async () => {
  bench = new Bench();
  port = await freePort();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await api?.close();
  api = undefined;
  await bench.close();
});

async function start(extra: Partial<ApiOptions> = {}): Promise<void> {
  api = await startApi({ ...bench.options, port, pollMs: 10, ...extra });
}

async function ask(path: string, headers: Record<string, string> = {}): Promise<IncomingMessage> {
  const request = get({ host: "127.0.0.1", port, path, headers });
  const [response] = (await once(request, "response")) as [IncomingMessage];
  return response;
}

/** Opens the stream and collects what it says. */
async function listen(query = "", headers: Record<string, string> = {}) {
  const response = await ask(`/api/events/stream${query}`, headers);
  let text = "";
  response.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
  const ended = new Promise<void>((resolve) => response.once("close", resolve));
  const messages = () =>
    text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => ActivityEvent.parse(JSON.parse(line.slice("data: ".length))).message);
  const shows = (...expected: string[]) => vi.waitFor(() => expect(messages()).toEqual(expected), { timeout: 10_000, interval: 5 });
  return { response, ended, messages, shows, text: () => text };
}

const say = (message: string) => bench.records.note("19:00", "note", message);

describe("over a real socket", () => {
  it("listens on 127.0.0.1 only, and refuses another host", async () => {
    await start();
    expect(api?.server.address()).toMatchObject({ address: "127.0.0.1", port });
    expect((await ask("/api/status")).statusCode).toBe(200);
    const stream = await ask("/api/events/stream", { host: `evil.example:${port}` });
    expect(stream.statusCode).toBe(403);
  });

  it("streams what is stored, then each new event, with numbers to go on from", async () => {
    say("one");
    say("two");
    await start();
    const stream = await listen();
    expect(stream.response.headers["content-type"]).toContain("text/event-stream");
    expect(stream.response.headers["content-security-policy"]).toContain("default-src 'none'");
    await stream.shows("one", "two");
    say("three");
    await stream.shows("one", "two", "three");
    expect(stream.text()).toContain(`id: ${bench.store.lastSeq()}\ndata: {`);
    stream.response.destroy();
  });

  it("goes on after ?after, or after Last-Event-ID, which counts for a client that reconnects", async () => {
    say("one");
    const first = bench.store.lastSeq();
    say("two");
    const second = bench.store.lastSeq();
    say("three");
    await start();
    const after = await listen(`?after=${first}`);
    await after.shows("two", "three");
    const reconnected = await listen(`?after=${first}`, { "last-event-id": String(second) });
    await reconnected.shows("three");
    const otherStore = await listen("?after=999999");
    await otherStore.shows("one", "two", "three");
    for (const { response } of [after, reconnected, otherStore]) response.destroy();
  });

  it("answers 400 to a number that is none", async () => {
    await start();
    expect((await ask("/api/events/stream?after=x")).statusCode).toBe(400);
    expect((await ask("/api/events/stream", { "last-event-id": "x" })).statusCode).toBe(400);
  });

  it("replays more events than one read of the store gives, without a gap", async () => {
    const all = Array.from({ length: 450 }, (_, i) => `event ${i}`);
    for (const each of all) say(each);
    await start({ pollMs: 60_000 });
    const stream = await listen();
    await stream.shows(...all);
    stream.response.destroy();
  });

  it("sends no token", async () => {
    say("said a-very-secret-token");
    await start({ clean: createRedactor({ GITHUB_TOKEN: "a-very-secret-token" }) });
    const stream = await listen();
    await stream.shows("said [redacted]");
    stream.response.destroy();
  });

  it("sends a comment now and then, so that a quiet line stays open", async () => {
    await start({ heartbeatMs: 30 });
    const stream = await listen();
    await vi.waitFor(() => expect(stream.text().match(/^: heartbeat$/gm)?.length).toBeGreaterThan(1), { timeout: 10_000 });
    expect(stream.messages()).toEqual([]);
    stream.response.destroy();
  });

  it("stops reading the store once the client is gone", async () => {
    await start();
    const reads = vi.spyOn(bench.store, "eventsAfter");
    const stream = await listen();
    await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(2));
    stream.response.destroy();
    await stream.ended;
    await vi.waitFor(async () => {
      const before = reads.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(reads).toHaveBeenCalledTimes(before);
    });
  });

  it("ends every stream when it shuts down, without waiting for the next look", async () => {
    await start({ pollMs: 60_000 });
    const stream = await listen();
    await vi.waitFor(() => expect(stream.text()).toContain("retry:"));
    const startedAt = Date.now();
    await api?.close();
    await stream.ended;
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(stream.response.complete).toBe(true);
  });
});

describe("npm run api", () => {
  let dir: string;
  let said: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dcd-api-"));
    said = [];
    for (const stream of ["log", "error"] as const) {
      vi.spyOn(console, stream).mockImplementation((line: unknown) => {
        said.push(String(line));
      });
    }
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    [[], 503],
    [["--fakes"], 200],
  ])("with %j serves until it is told to stop", async (args, repos) => {
    const ended = main(args, { API_PORT: String(port) }, dir);
    await vi.waitFor(() => expect(said.join("\n")).toContain(`http://127.0.0.1:${port}`), { timeout: 10_000 });
    expect((await ask("/api/repos")).statusCode).toBe(repos);
    expect((await ask("/api/status")).statusCode).toBe(200);
    process.emit("SIGTERM", "SIGTERM");
    expect(await ended).toBe(0);
  });

  it("explains a port that is taken, one that is no port, and an unknown option", async () => {
    await start();
    expect(await main([], { API_PORT: String(port) }, dir)).toBe(1);
    expect(said.join()).toContain("API_PORT");
    expect(said.join()).toContain("in use");
    expect(await main([], { API_PORT: "many" }, dir)).toBe(1);
    expect(said.at(-1)).toContain("API_PORT must be");
    expect(await main(["--fake"], {}, dir)).toBe(1);
    expect(said.at(-1)).toContain("--fake");
  });
});
