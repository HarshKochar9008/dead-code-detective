import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { voiceScript } from "@dcd/contracts";
import type { Store } from "@dcd/store";
import { z } from "zod";
import type { CrewConfig } from "./config.ts";
import { buildReport } from "./report.ts";

const SECOND_MS = 1_000;
const ANSWER_SHOWN = 200;

function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

const Voice = z.strictObject({
  url: z
    .url({ protocol: /^https?$/, error: "VOICE_URL must be an http or https address, such as https://api.openai.com/v1" })
    .transform(withoutTrailingSlashes),
  model: z.string().min(1),
  name: z.string().min(1),
  speed: z.coerce.number().min(0.25, "VOICE_SPEED must be from 0.25 to 4").max(4, "VOICE_SPEED must be from 0.25 to 4"),
  /** A local voice on a CPU can take minutes for the whole note. */
  timeoutS: z.coerce.number().int("VOICE_TIMEOUT_S must be a whole number of seconds").positive("VOICE_TIMEOUT_S must be above 0"),
  key: z.string().min(1).optional(),
});
export type Voice = z.infer<typeof Voice>;

const OFF =
  "The voice is off. Set VOICE_URL in .env to an OpenAI-compatible speech service, such as https://api.openai.com/v1 with " +
  "VOICE_API_KEY, or a free local one such as Kokoro or KittenTTS. See the README, under Hear your morning report.";

/** The speech service from `.env`, or nothing if VOICE_URL is not set. The key stays in this process. */
export function readVoice(env: NodeJS.ProcessEnv): Voice | undefined {
  const url = env.VOICE_URL?.trim();
  if (!url) return undefined;
  const given = (name: string) => env[name]?.trim() || undefined;
  const result = Voice.safeParse({
    url,
    model: given("VOICE_MODEL") ?? "tts-1",
    name: given("VOICE_NAME") ?? "alloy",
    speed: given("VOICE_SPEED") ?? "1",
    timeoutS: given("VOICE_TIMEOUT_S") ?? "600",
    key: given("VOICE_API_KEY"),
  });
  if (result.success) return { ...result.data, key: result.data.key };
  throw new Error(`The voice settings are not valid: ${result.error.issues.map(({ message }) => message).join(". ")}`);
}

/**
 * Readings already made, one for each shift and one for each of its sentences, with the request that made each.
 * shortcut: kept in memory, so a restart makes each reading once more; save them beside report.md if that is too slow.
 */
export type VoiceCache = Map<string, { request: string; audio: Uint8Array }>;

export interface SpeakOptions {
  store: Store;
  shiftId: string;
  config: CrewConfig;
  voice: Voice | undefined;
  /** One sentence of the script, counted from 0, instead of the whole report. */
  line?: number;
  fetch?: typeof fetch;
  now?: () => Date;
  /** A reading asked for again, in the same words and the same voice, comes from here and is not made again. */
  cache?: VoiceCache;
}

export interface VoiceNoteOptions extends SpeakOptions {
  runsDir: string;
}

/** Writes a file in place only when it is whole, so that a kill never leaves half of one. */
function save(file: string, data: string | Uint8Array): void {
  writeFileSync(`${file}.tmp`, data);
  renameSync(`${file}.tmp`, file);
}

/**
 * Reads the morning report, or one sentence of it, aloud through an OpenAI-compatible speech service. Gives the script's
 * words and the WAV, and saves nothing.
 */
export async function speakReport({ store, shiftId, config, voice, line, fetch: send = fetch, now = () => new Date(), cache }: SpeakOptions): Promise<{ lines: string[]; audio: Uint8Array }> {
  if (!voice) throw new Error(OFF);
  if (!store.shift(shiftId)) throw new Error(`There is no shift ${shiftId}`);
  const lines = voiceScript(buildReport(store, shiftId, { config, now: now() }));
  const input = line === undefined ? lines.join(" ") : lines[line];
  if (input === undefined) throw new Error(`The report has ${lines.length} sentences, so there is no sentence ${line}`);
  const body = JSON.stringify({ model: voice.model, voice: voice.name, input, speed: voice.speed, response_format: "wav" });
  const request = `${voice.url} ${body}`;
  const key = line === undefined ? shiftId : `${shiftId} ${line}`;
  const kept = cache?.get(key);
  if (kept?.request === request) return { lines, audio: kept.audio };
  const response = await send(`${voice.url}/audio/speech`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(voice.key && { authorization: `Bearer ${voice.key}` }) },
    body,
    signal: AbortSignal.timeout(voice.timeoutS * SECOND_MS),
  });
  if (!response.ok) {
    const answer = (await response.text()).slice(0, ANSWER_SHOWN);
    throw new Error(`The speech service answered ${response.status}: ${answer}`);
  }
  const type = response.headers.get("content-type") ?? "";
  if (!type.startsWith("audio/")) throw new Error(`The speech service gave something that is not sound (${type || "no type"})`);
  const audio = new Uint8Array(await response.arrayBuffer());
  cache?.set(key, { request, audio });
  return { lines, audio };
}

/** Saves the morning report read aloud beside `report.md`, with its words, and gives the sound file. */
export async function makeVoiceNote(options: VoiceNoteOptions): Promise<string> {
  const { lines, audio } = await speakReport(options);
  const dir = join(options.runsDir, options.shiftId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "report-voice.wav");
  save(file, audio);
  save(join(dir, "report-voice.txt"), `${lines.join("\n")}\n`);
  return file;
}
