import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { voiceScript } from "@dcd/contracts";
import { type Store, createRedactor } from "@dcd/store";
import type { CrewConfig } from "./config.ts";
import { buildReport } from "./report.ts";
import { renderMarkdown } from "./report-markdown.ts";

/** Discord refuses a message longer than this. */
const MAX_MESSAGE = 2000;
/** Discord refuses a file larger than this from a server without boosts. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ANSWER_SHOWN = 200;
const POST_TIMEOUT_MS = 60_000;
const CUT = "The rest is in report.md.";
const DISCORD_HOSTS = new Set(["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"]);
const NOT_A_WEBHOOK =
  "DISCORD_WEBHOOK_URL must be a Discord webhook, such as https://discord.com/api/webhooks/<id>/<token>. " +
  "In Discord: Server Settings, Integrations, Webhooks, New Webhook, Copy Webhook URL";
const OFF =
  "Discord is off. Set DISCORD_WEBHOOK_URL in .env to a webhook of the channel that should get the report. " +
  "See the README, under Hear your morning report.";

/** The webhook from `.env`, or nothing if DISCORD_WEBHOOK_URL is not set. Its token is a secret, so it is never shown. */
export function readDiscord(env: NodeJS.ProcessEnv): string | undefined {
  const given = env.DISCORD_WEBHOOK_URL?.trim();
  if (!given) return undefined;
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    throw new Error(NOT_A_WEBHOOK);
  }
  if (url.protocol !== "https:" || !DISCORD_HOSTS.has(url.hostname) || !url.pathname.startsWith("/api/webhooks/")) {
    throw new Error(NOT_A_WEBHOOK);
  }
  return given;
}

/** The lines as one message that Discord takes. A message that is too long ends at a whole line, and says so. */
export function discordText(lines: readonly string[]): string {
  const whole = lines.join("\n");
  if (whole.length <= MAX_MESSAGE) return whole;
  const kept: string[] = [];
  let length = CUT.length;
  for (const line of lines) {
    if (length + line.length + 1 > MAX_MESSAGE) break;
    kept.push(line);
    length += line.length + 1;
  }
  return [...kept, CUT].join("\n");
}

export interface DiscordOptions {
  store: Store;
  runsDir: string;
  shiftId: string;
  config: CrewConfig;
  webhook: string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Posts the morning report to a Discord channel: the words the voice says, the written report, and the voice note if
 * `--voice-report` made one. Pings nobody. Gives the names of the files it sent.
 */
export async function sendToDiscord({ store, runsDir, shiftId, config, webhook, fetch: send = fetch, now = () => new Date() }: DiscordOptions): Promise<string[]> {
  if (!webhook) throw new Error(OFF);
  if (!store.shift(shiftId)) throw new Error(`There is no shift ${shiftId}`);
  const report = buildReport(store, shiftId, { config, now: now() });
  const clean = createRedactor();

  const form = new FormData();
  const payload = { content: discordText(voiceScript(report)), username: "Dead Code Detective", allowed_mentions: { parse: [] } };
  form.append("payload_json", JSON.stringify(payload));
  const files: [string, Blob][] = [["report.md", new Blob([clean(renderMarkdown(report))], { type: "text/markdown" })]];
  const voiceFile = join(runsDir, shiftId, "report-voice.wav");
  if (existsSync(voiceFile)) {
    if (statSync(voiceFile).size <= MAX_FILE_BYTES) files.push(["report-voice.wav", new Blob([readFileSync(voiceFile)], { type: "audio/wav" })]);
    else console.log("The voice note is larger than Discord takes, so it is not sent.");
  }
  files.forEach(([name, blob], index) => form.append(`files[${index}]`, blob, name));

  const response = await send(`${webhook}?wait=true`, { method: "POST", body: form, signal: AbortSignal.timeout(POST_TIMEOUT_MS) });
  if (!response.ok) {
    const answer = (await response.text()).slice(0, ANSWER_SHOWN);
    throw new Error(`Discord answered ${response.status}: ${answer}`);
  }
  return files.map(([name]) => name);
}
