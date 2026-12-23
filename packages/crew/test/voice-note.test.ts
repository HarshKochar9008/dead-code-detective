import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { voiceScript } from "@dcd/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { buildReport, readConfig } from "../src/index.ts";
import { type VoiceCache, makeVoiceNote, readVoice, speakReport } from "../src/voice-note.ts";
import { Records, SHIFT, at } from "./report-helpers.ts";

const WAV = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
const URL_ = "http://127.0.0.1:3900/v1";

let records: Records | undefined;
afterEach(() => {
  records?.close();
  if (records) rmSync(records.dir, { recursive: true, force: true });
  records = undefined;
});

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type Send = typeof globalThis.fetch;

function speaker(answer: () => Response): { send: Send; sent: Sent[] } {
  const sent: Sent[] = [];
  const fake = (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) as Record<string, unknown> });
    return Promise.resolve(answer());
  };
  return { send: fake as unknown as Send, sent };
}

const opened = (): Records => {
  records ??= new Records();
  return records;
};
const wav = () => new Response(WAV, { headers: { "content-type": "audio/wav" } });
const options = (send: Send, env: NodeJS.ProcessEnv = { VOICE_URL: URL_ }) => ({
  store: opened().store,
  runsDir: join(opened().dir, "runs"),
  shiftId: SHIFT,
  config: readConfig({}),
  voice: readVoice(env),
  fetch: send,
  now: () => new Date(at("02:00")),
});

describe("readVoice", () => {
  it("is off without VOICE_URL, and fills in the rest", () => {
    expect(readVoice({})).toBeUndefined();
    expect(readVoice({ VOICE_URL: `${URL_}/` })).toEqual({ url: URL_, model: "tts-1", name: "alloy", speed: 1, timeoutS: 600, key: undefined });
    expect(readVoice({ VOICE_URL: URL_, VOICE_MODEL: "kittentts", VOICE_NAME: "expr-voice-2-f", VOICE_SPEED: "1.3", VOICE_TIMEOUT_S: "900", VOICE_API_KEY: "k" })).toEqual({
      url: URL_,
      model: "kittentts",
      name: "expr-voice-2-f",
      speed: 1.3,
      timeoutS: 900,
      key: "k",
    });
  });

  it.each([
    [{ VOICE_URL: "not a url" }, "VOICE_URL"],
    [{ VOICE_URL: "file:///tmp/v1" }, "VOICE_URL"],
    [{ VOICE_URL: URL_, VOICE_SPEED: "9" }, "VOICE_SPEED"],
    [{ VOICE_URL: URL_, VOICE_TIMEOUT_S: "0" }, "VOICE_TIMEOUT_S"],
  ])("refuses %j", (env, name) => {
    expect(() => readVoice(env)).toThrow(name);
  });
});

describe("makeVoiceNote", () => {
  it("speaks the report's script and saves the sound and the words beside the report", async () => {
    const { send, sent } = speaker(wav);
    const file = await makeVoiceNote(options(send, { VOICE_URL: URL_, VOICE_API_KEY: "secret-key", VOICE_SPEED: "1.3" }));

    const lines = voiceScript(buildReport(opened().store, SHIFT, { config: readConfig({}), now: new Date(at("02:00")) }));
    expect(sent).toEqual([
      {
        url: `${URL_}/audio/speech`,
        headers: { "content-type": "application/json", authorization: "Bearer secret-key" },
        body: { model: "tts-1", voice: "alloy", input: lines.join(" "), speed: 1.3, response_format: "wav" },
      },
    ]);
    expect(file).toBe(join(opened().dir, "runs", SHIFT, "report-voice.wav"));
    expect(new Uint8Array(readFileSync(file))).toEqual(WAV);
    expect(readFileSync(join(opened().dir, "runs", SHIFT, "report-voice.txt"), "utf8")).toBe(`${lines.join("\n")}\n`);
  });

  it("makes a reading once, and again only when its words or its voice change", async () => {
    const { send, sent } = speaker(wav);
    const cache: VoiceCache = new Map();
    const first = await speakReport({ ...options(send), cache });
    expect((await speakReport({ ...options(send), cache })).audio).toBe(first.audio);
    expect(await makeVoiceNote({ ...options(send), cache })).toContain("report-voice.wav");
    expect(sent).toHaveLength(1);

    await speakReport({ ...options(send, { VOICE_URL: URL_, VOICE_NAME: "Luna" }), cache });
    // A new suspect changes what the report says.
    opened().finding("unusedHelper");
    await speakReport({ ...options(send, { VOICE_URL: URL_, VOICE_NAME: "Luna" }), cache });
    expect(sent.map(({ body }) => body.voice)).toEqual(["alloy", "Luna", "Luna"]);
  });

  it("reads one sentence when asked for it, keeps it apart from the whole reading, and says when there is no such sentence", async () => {
    const { send, sent } = speaker(wav);
    const cache: VoiceCache = new Map();
    const { lines } = await speakReport({ ...options(send), line: 1, cache });
    await speakReport({ ...options(send), line: 1, cache });
    await speakReport({ ...options(send), cache });
    expect(sent.map(({ body }) => body.input)).toEqual([lines[1], lines.join(" ")]);
    await expect(speakReport({ ...options(send), line: lines.length })).rejects.toThrow(`no sentence ${lines.length}`);
  });

  it("sends no key when there is none", async () => {
    const { send, sent } = speaker(wav);
    await makeVoiceNote(options(send));
    expect(sent[0]?.headers).toEqual({ "content-type": "application/json" });
  });

  it.each([
    ["an error", () => new Response("model not found", { status: 404 }), /404.*model not found/],
    ["something that is not sound", () => new Response("<html>", { headers: { "content-type": "text/html" } }), /not sound.*text\/html/],
  ])("says what the voice answered when it answers %s, and saves nothing", async (_what, answer, message) => {
    await expect(makeVoiceNote(options(speaker(answer).send))).rejects.toThrow(message);
    expect(existsSync(join(opened().dir, "runs", SHIFT, "report-voice.wav"))).toBe(false);
  });

  it("says how to turn the voice on when it is off", async () => {
    await expect(makeVoiceNote(options(speaker(wav).send, {}))).rejects.toThrow(/VOICE_URL/);
  });

  it("says when there is no such shift", async () => {
    await expect(makeVoiceNote({ ...options(speaker(wav).send), shiftId: "nope" })).rejects.toThrow("There is no shift nope");
  });
});
