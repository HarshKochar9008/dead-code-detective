import { describe, expect, it } from "vitest";
import { channelFor } from "../src/cli.ts";

describe("the Discord channel of the webhook", () => {
  const WEBHOOK = "https://discord.com/api/webhooks/111/token";

  it("asks Discord once for each webhook", async () => {
    const asked: string[] = [];
    const lookup = (webhook: string) => {
      asked.push(webhook);
      return Promise.resolve("https://discord.com/channels/222/333");
    };
    const known = new Map<string, string>();
    const first = await channelFor(WEBHOOK, known, lookup);
    const again = await channelFor(WEBHOOK, known, lookup);
    expect(first).toEqual({ channel: "https://discord.com/channels/222/333", channelProblem: null });
    expect(again).toEqual(first);
    expect(asked).toEqual([WEBHOOK]);
  });

  it("is nothing without a webhook, and says why when Discord does not answer, asking again next time", async () => {
    const known = new Map<string, string>();
    expect(await channelFor(undefined, known)).toEqual({ channel: null, channelProblem: null });
    const failing = () => Promise.reject(new Error("Discord answered the webhook with status 404"));
    expect(await channelFor(WEBHOOK, known, failing)).toEqual({ channel: null, channelProblem: "Discord answered the webhook with status 404" });
    expect(known.size).toBe(0);
  });
});
