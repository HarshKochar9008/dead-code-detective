import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Report, headlineText } from "@dcd/contracts";
import { type Store, createRedactor } from "@dcd/store";
import type { CrewConfig } from "./config.ts";
import { buildReport } from "./report.ts";
import { renderMarkdown } from "./report-markdown.ts";

/** Discord refuses a file larger than this from a server without boosts. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ANSWER_SHOWN = 200;
const POST_TIMEOUT_MS = 60_000;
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

const SNOWFLAKE = /^\d{1,25}$/;

/**
 * The address of the channel the webhook posts to, to open in Discord. Reading a webhook with its token needs no other key,
 * and posts nothing. A webhook says its server and channel only by number, so the address is built from them.
 */
export async function channelOf(webhook: string, send: typeof fetch = fetch): Promise<string> {
  const answer = await send(webhook, { method: "GET", signal: AbortSignal.timeout(10_000) });
  if (!answer.ok) throw new Error(`Discord answered the webhook with status ${answer.status}`);
  const body: unknown = await answer.json();
  const { guild_id: server, channel_id: channel } = (body ?? {}) as { guild_id?: unknown; channel_id?: unknown };
  if (typeof server !== "string" || typeof channel !== "string" || !SNOWFLAKE.test(server) || !SNOWFLAKE.test(channel)) {
    throw new Error("Discord did not say which channel the webhook posts to");
  }
  return `https://discord.com/channels/${server}/${channel}`;
}

/** The card's colour: red when something was stopped, amber when a person is needed, green when something is ready. */
function colourOf({ failures, decisions, counts }: Report): number {
  if (failures.length > 0) return 0xe5484d;
  if (decisions.length > 0) return 0xf7b92f;
  return counts.readyPrs > 0 ? 0x30a46c : 0x8b98a5;
}

/** A repository's name, in code so that Discord shows it as it is. A backtick would end the code, so it goes. */
const asCode = (text: string): string => `\`${text.replaceAll("`", "")}\``;

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export interface DiscordCard {
  title: string;
  description: string;
  color: number;
  fields: { name: string; value: string; inline?: boolean }[];
  footer: { text: string };
  timestamp: string;
}

/** The report as one Discord card: what it comes to, the five numbers side by side, and the budget. report.md has the rest. */
export function discordCard(report: Report): DiscordCard {
  const { counts, decisions, repos, night, fake } = report;
  const number = (name: string, value: number) => ({ name, value: String(value), inline: true });
  const names = repos.map(({ repo }) => asCode(repo)).join(", ");
  return {
    title: `${fake ? "FAKE: " : ""}Morning report · ${DAY.format(new Date(night.startedAt))}`,
    description: `**${headlineText(report)}**`,
    color: colourOf(report),
    fields: [
      number("Flagged", counts.found),
      number("In use", counts.kept),
      number("May be unused", counts.dead),
      number("Needs you", decisions.length),
      number("PRs ready", counts.readyPrs),
      ...(names ? [{ name: "Repositories", value: names }] : []),
      { name: "Budget", value: `${night.use.model.used} of ${night.use.model.cap} model calls · ${night.use.tirion.used} of ${night.use.tirion.cap} patch runs` },
    ],
    footer: { text: `Dead Code Detective · ${night.endedAt === null ? "still under way" : "shift finished"} · details in report.md` },
    timestamp: report.generatedAt,
  };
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
  const payload = { embeds: [discordCard(report)], username: "Dead Code Detective", allowed_mentions: { parse: [] } };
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
