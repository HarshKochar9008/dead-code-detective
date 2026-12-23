import { once } from "node:events";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type CrewConfig, FAKE_REPOS, channelOf, checkSetup, makeVoiceNote, readConfig, readDiscord, readSetup, readVoice, sendToDiscord, speakReport, type VoiceCache } from "@dcd/crew";
import { readRepos } from "@dcd/integrations";
import { type Store, openStore } from "@dcd/store";
import { z } from "zod";
import { type ApiServices, startApi } from "./server.ts";

const WEB_DIR = join(import.meta.dirname, "../../web/dist");
const Port = z.coerce.number().int().min(1).max(65_535).default(4310);

function readPort(env: NodeJS.ProcessEnv): number {
  const { data, error } = Port.safeParse(env.API_PORT?.trim() || undefined);
  if (error) throw new Error("API_PORT must be a whole number from 1 to 65535");
  return data;
}

function explain(error: unknown, env: NodeJS.ProcessEnv): string {
  if (!(error instanceof Error)) return String(error);
  const isTaken = "code" in error && error.code === "EADDRINUSE";
  return isTaken ? `Port ${readPort(env)} is in use. Is the API running already? Otherwise set another API_PORT` : error.message;
}

async function stopSignal(): Promise<void> {
  const ended = new AbortController();
  const signals = ["SIGINT", "SIGTERM"].map((name) => once(process, name, { signal: ended.signal }));
  await Promise.race(signals);
  ended.abort();
  await Promise.allSettled(signals);
}

/** A setting that is wrong says why, and is off. */
function tryRead<Value>(read: () => Value): { value: Value | undefined; problem: string | null } {
  try {
    return { value: read(), problem: null };
  } catch (error) {
    return { value: undefined, problem: error instanceof Error ? error.message : String(error) };
  }
}

/** Where a webhook posts does not change, so Discord is asked once for each webhook. */
export async function channelFor(
  webhook: string | undefined,
  known: Map<string, string>,
  lookup: (webhook: string) => Promise<string> = channelOf,
): Promise<{ channel: string | null; channelProblem: string | null }> {
  if (!webhook) return { channel: null, channelProblem: null };
  const seen = known.get(webhook);
  if (seen) return { channel: seen, channelProblem: null };
  try {
    const channel = await lookup(webhook);
    known.set(webhook, channel);
    return { channel, channelProblem: null };
  } catch (error) {
    return { channel: null, channelProblem: error instanceof Error ? error.message : String(error) };
  }
}

/** The same work as npm run crew -- --check, --voice-report and --discord-report, read from .env at each request. */
export function realServices(store: Store, config: CrewConfig, env: NodeJS.ProcessEnv, root: string, fakes: boolean): ApiServices {
  const runsDir = join(root, fakes ? "runs-fakes" : "runs");
  const channels = new Map<string, string>();
  // Playing the report again, or making its voice note after Listen, is then at once.
  const cache: VoiceCache = new Map();
  return {
    checkSetup: () => checkSetup(readSetup(root, env)),
    integrations: async () => {
      const voice = tryRead(() => readVoice(env));
      const discord = tryRead(() => readDiscord(env));
      // Only the host of the speech service is shown: its address may carry a key.
      const service = voice.value ? new URL(voice.value.url).host : null;
      return {
        voice: { on: voice.value !== undefined, service, problem: voice.problem },
        discord: { on: discord.value !== undefined, problem: discord.problem, ...(await channelFor(discord.value, channels)) },
      };
    },
    voiceNote: (shiftId) => makeVoiceNote({ store, runsDir, shiftId, config, voice: readVoice(env), cache }),
    speak: async (shiftId, line) => (await speakReport({ store, shiftId, line, config, voice: readVoice(env), cache })).audio,
    postToDiscord: (shiftId) => sendToDiscord({ store, runsDir, shiftId, config, webhook: readDiscord(env) }),
  };
}

async function serve(fakes: boolean, env: NodeJS.ProcessEnv, root: string): Promise<void> {
  const port = readPort(env);
  const config = readConfig(env);
  const store = openStore(join(root, fakes ? "data-fakes" : "data"));
  try {
    const repos = fakes ? () => FAKE_REPOS.map((repo) => ({ repo })) : () => readRepos(join(root, "repos.json"));
    const services = realServices(store, config, env, root, fakes);
    // With fakes nothing is saved: the real .env stays as it is.
    const settings = fakes ? undefined : { envFile: join(root, ".env"), exampleFile: join(root, ".env.example"), env };
    const app = await startApi({ store, config, repos, port, fakes, webDir: WEB_DIR, services, ...(settings && { settings }) });
    console.log(`The API${fakes ? ", with the data of the fakes," : ""} is at http://127.0.0.1:${port}. Ctrl+C stops it.`);
    await stopSignal();
    await app.close();
  } finally {
    store.close();
  }
}

/** Serves until SIGINT or SIGTERM, and gives the exit code. The data is in `root`. */
export async function main(args: string[], env: NodeJS.ProcessEnv = process.env, root = process.cwd()): Promise<number> {
  try {
    const { values } = parseArgs({ args, options: { fakes: { type: "boolean", default: false } } });
    await serve(values.fakes, env, root);
    return 0;
  } catch (error) {
    console.error(explain(error, env));
    return 1;
  }
}
