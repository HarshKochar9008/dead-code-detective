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

export interface VoiceNoteOptions {
  store: Store;
  runsDir: string;
  shiftId: string;
  config: CrewConfig;
  voice: Voice | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** Writes a file in place only when it is whole, so that a kill never leaves half of one. */
function save(file: string, data: string | Uint8Array): void {
  writeFileSync(`${file}.tmp`, data);
  renameSync(`${file}.tmp`, file);
}

/**
 * Reads the morning report aloud through an OpenAI-compatible speech service, and saves the sound and its words beside
 * `report.md`. Gives the sound file. The words are the same as the dashboard's Listen button says.
 */
export async function makeVoiceNote({ store, runsDir, shiftId, config, voice, fetch: send = fetch, now = () => new Date() }: VoiceNoteOptions): Promise<string> {
  if (!voice) throw new Error(OFF);
  if (!store.shift(shiftId)) throw new Error(`There is no shift ${shiftId}`);
  const lines = voiceScript(buildReport(store, shiftId, { config, now: now() }));
  const response = await send(`${voice.url}/audio/speech`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(voice.key && { authorization: `Bearer ${voice.key}` }) },
    body: JSON.stringify({ model: voice.model, voice: voice.name, input: lines.join(" "), speed: voice.speed, response_format: "wav" }),
    signal: AbortSignal.timeout(voice.timeoutS * SECOND_MS),
  });
  if (!response.ok) {
    const answer = (await response.text()).slice(0, ANSWER_SHOWN);
    throw new Error(`The speech service answered ${response.status}: ${answer}`);
  }
  const type = response.headers.get("content-type") ?? "";
  if (!type.startsWith("audio/")) throw new Error(`The speech service gave something that is not sound (${type || "no type"})`);

  const dir = join(runsDir, shiftId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "report-voice.wav");
  save(file, new Uint8Array(await response.arrayBuffer()));
  save(join(dir, "report-voice.txt"), `${lines.join("\n")}\n`);
  return file;
}
