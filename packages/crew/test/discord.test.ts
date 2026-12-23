import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { headlineText } from "@dcd/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { buildReport, readConfig } from "../src/index.ts";
import { channelOf, discordCard, readDiscord, sendToDiscord } from "../src/discord.ts";
import { Records, SHIFT, at } from "./report-helpers.ts";

const HOOK = "https://discord.com/api/webhooks/123/abc-secret";

let records: Records | undefined;
afterEach(() => {
  records?.close();
  if (records) rmSync(records.dir, { recursive: true, force: true });
  records = undefined;
});

const opened = (): Records => {
  records ??= new Records();
  return records;
};

interface Posted {
  url: string;
  payload: { embeds: unknown[]; username: string; allowed_mentions: { parse: string[] } };
  files: { name: string; size: number }[];
}

type Send = typeof globalThis.fetch;

function discord(answer: () => Response = () => new Response("{}", { status: 200 })): { send: Send; posted: Posted[] } {
  const posted: Posted[] = [];
  const fake = (url: string, init: RequestInit) => {
    const form = init.body as FormData;
    const files = [...form.entries()].flatMap(([, value]) => (value instanceof File ? [{ name: value.name, size: value.size }] : []));
    posted.push({ url, payload: JSON.parse(form.get("payload_json") as string) as Posted["payload"], files });
    return Promise.resolve(answer());
  };
  return { send: fake as unknown as Send, posted };
}

const options = (send: Send, env: NodeJS.ProcessEnv = { DISCORD_WEBHOOK_URL: HOOK }) => ({
  store: opened().store,
  runsDir: join(opened().dir, "runs"),
  shiftId: SHIFT,
  config: readConfig({}),
  webhook: readDiscord(env),
  fetch: send,
  now: () => new Date(at("02:00")),
});

describe("readDiscord", () => {
  it("is off without DISCORD_WEBHOOK_URL", () => {
    expect(readDiscord({})).toBeUndefined();
    expect(readDiscord({ DISCORD_WEBHOOK_URL: ` ${HOOK} ` })).toBe(HOOK);
    expect(readDiscord({ DISCORD_WEBHOOK_URL: "https://discordapp.com/api/webhooks/1/x" })).toBe("https://discordapp.com/api/webhooks/1/x");
  });

  it.each(["not a url", "ftps://discord.com/api/webhooks/1/x", "https://evil.example/api/webhooks/1/x", "https://discord.com/channels/1/2"])(
    "refuses %s, and does not repeat it",
    (url) => {
      expect(() => readDiscord({ DISCORD_WEBHOOK_URL: url })).toThrow(/^DISCORD_WEBHOOK_URL must be a Discord webhook/);
      expect(() => readDiscord({ DISCORD_WEBHOOK_URL: url })).not.toThrow(url);
    },
  );
});

describe("sendToDiscord", () => {
  it("posts one short card, with the written report, and pings nobody", async () => {
    const { send, posted } = discord();
    const sent = await sendToDiscord(options(send));

    const report = buildReport(opened().store, SHIFT, { config: readConfig({}), now: new Date(at("02:00")) });
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe(`${HOOK}?wait=true`);
    expect(posted[0]?.payload).toEqual({ embeds: [discordCard(report)], username: "Dead Code Detective", allowed_mentions: { parse: [] } });
    expect(posted[0]?.files.map(({ name }) => name)).toEqual(["report.md"]);
    expect(sent).toEqual(["report.md"]);
  });

  it("attaches the voice note when there is one", async () => {
    const dir = join(opened().dir, "runs", SHIFT);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "report-voice.wav"), new Uint8Array([1, 2, 3]));
    const { send, posted } = discord();
    expect(await sendToDiscord(options(send))).toEqual(["report.md", "report-voice.wav"]);
    expect(posted[0]?.files).toEqual([
      { name: "report.md", size: expect.any(Number) as number },
      { name: "report-voice.wav", size: 3 },
    ]);
  });

  it("makes the card from the report: the headline, the five numbers side by side, and the budget", () => {
    const report = buildReport(opened().store, SHIFT, { config: readConfig({}), now: new Date(at("02:00")) });
    const card = discordCard(report);
    expect(card.description).toBe(`**${headlineText(report)}**`);
    expect(card.fields.slice(0, 5)).toEqual([
      { name: "Flagged", value: String(report.counts.found), inline: true },
      { name: "In use", value: String(report.counts.kept), inline: true },
      { name: "May be unused", value: String(report.counts.dead), inline: true },
      { name: "Needs you", value: String(report.decisions.length), inline: true },
      { name: "PRs ready", value: String(report.counts.readyPrs), inline: true },
    ]);
    expect(card.fields.at(-1)?.name).toBe("Budget");
    expect(card.timestamp).toBe(report.generatedAt);
  });

  it("keeps a repository's name from turning into Markdown", () => {
    const report = buildReport(opened().store, SHIFT, { config: readConfig({}), now: new Date(at("02:00")) });
    const odd = { ...report, repos: [{ ...report.repos[0]!, repo: "o/`*x*`@everyone" }] };
    const repos = discordCard(odd).fields.find(({ name }) => name === "Repositories");
    expect(repos?.value).toBe("`o/*x*@everyone`");
  });

  it("says what Discord answered, without the webhook's secret", async () => {
    const { send } = discord(() => new Response('{"message": "Unknown Webhook"}', { status: 404 }));
    const failure = sendToDiscord(options(send));
    await expect(failure).rejects.toThrow(/404.*Unknown Webhook/);
    await expect(failure).rejects.not.toThrow("abc-secret");
  });

  it("says how to turn it on when it is off", async () => {
    await expect(sendToDiscord(options(discord().send, {}))).rejects.toThrow(/DISCORD_WEBHOOK_URL/);
  });

  it("says when there is no such shift", async () => {
    await expect(sendToDiscord({ ...options(discord().send), shiftId: "nope" })).rejects.toThrow("There is no shift nope");
  });
});

describe("channelOf", () => {
  const WEBHOOK = "https://discord.com/api/webhooks/111/secret-token";
  const answering = (status: number, body: unknown, seen: string[] = []): Send =>
    (input, init) => {
      seen.push(`${init?.method ?? "GET"} ${input instanceof Request ? input.url : input.toString()}`);
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    };

  it("only reads the webhook, and gives the address of its channel", async () => {
    const seen: string[] = [];
    const channel = await channelOf(WEBHOOK, answering(200, { guild_id: "222", channel_id: "333", token: "x" }, seen));
    expect(channel).toBe("https://discord.com/channels/222/333");
    expect(seen).toEqual([`GET ${WEBHOOK}`]);
  });

  it("says why there is no channel, without the webhook's token", async () => {
    await expect(channelOf(WEBHOOK, answering(401, { message: "Invalid Webhook Token" }))).rejects.toThrow(/status 401/);
    await expect(channelOf(WEBHOOK, answering(401, {}))).rejects.not.toThrow(/secret-token/);
    await expect(channelOf(WEBHOOK, answering(200, { guild_id: "x/../", channel_id: "333" }))).rejects.toThrow(/did not say/);
  });
});
