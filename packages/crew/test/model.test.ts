import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { InfraError } from "@dcd/integrations";
import { agent, createOmega } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { VENDORS, createModel, readModel } from "../src/index.ts";

const KEY = "marker-model-key-123456";
const vendors = Object.entries(VENDORS);

describe("MODEL", () => {
  it.each(vendors)("takes the key of %s from %s", (vendor, keyName) => {
    const id = `${vendor}:some/model:free`;
    expect(readModel({ MODEL: ` ${id} `, [keyName]: KEY, OTHER_API_KEY: "other" })).toEqual({ id, key: KEY });
  });

  it.each([
    ["is missing", {}, "MODEL is not set"],
    ["has no vendor", { MODEL: KEY }, "MODEL must be vendor:model"],
    ["has no model", { MODEL: "openai:" }, "MODEL must be vendor:model"],
    ["has an unknown vendor", { MODEL: `acme:${KEY}`, ACME_API_KEY: KEY }, "MODEL names a vendor that is not supported"],
    ["names a property of every object", { MODEL: "constructor:x" }, "MODEL names a vendor that is not supported"],
    ["has no key", { MODEL: "openai:gpt", OPENAI_API_KEY: " ", ANTHROPIC_API_KEY: KEY }, "OPENAI_API_KEY is not set"],
  ])("that %s is explained by name, without its value", (_kind, env, message) => {
    expect(() => readModel(env)).toThrow(message);
    expect(() => readModel(env)).not.toThrow(KEY);
  });

  it("has its vendors and their keys listed for people", () => {
    for (const file of [".env.example", "README.md"]) {
      const text = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
      for (const [vendor, keyName] of vendors) expect(text).toMatch(new RegExp(`${vendor}.*${keyName}`));
    }
  });
});

describe("a model", () => {
  /** Asks every vendor's model once through Omega, and counts the requests that really go out. */
  async function ask(id: string, answer: (init: RequestInit | undefined) => Promise<Response>) {
    const requests: { url: string; body: string }[] = [];
    const fetch = (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: url instanceof Request ? url.url : String(url), body: typeof init?.body === "string" ? init.body : "" });
      return answer(init);
    };
    const model = createModel({ id, key: KEY }, { fetch, idleMs: 100, totalMs: 300 });
    const asker = agent({ name: "asker", model: id, instructions: "Answer.", tools: [] });
    const app = createOmega({ agents: [asker], providers: [model], askAgents: false, modelRetry: false });
    const failure = await app.run("asker", "Well?").then(() => undefined, (error: unknown) => error);
    return { failure, requests };
  }

  const replyWith = (status: number) => () =>
    Promise.resolve(new Response(JSON.stringify({ error: { message: `no, ${KEY}` } }), { status }));
  const hang = (init: RequestInit | undefined) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error));
    });
  const temporary: [string, (init: RequestInit | undefined) => Promise<Response>][] = [
    ["429", replyWith(429)],
    ["500", replyWith(500)],
    ["529", replyWith(529)],
    ["no answer", hang],
    ["no network", () => Promise.reject(new TypeError("fetch failed"))],
  ];

  describe.each(vendors.map(([vendor]) => vendor))("of %s", (vendor) => {
    it.each(temporary)("sends one request for %s, which may work later", async (_kind, answer) => {
      const { failure, requests } = await ask(`${vendor}:some-model`, answer);
      expect(requests).toHaveLength(1);
      expect(failure).toBeInstanceOf(InfraError);
      expect(inspect(failure, { depth: 9 })).not.toContain(KEY);
    });

    it.each([400, 401, 422])("says why for %d, once and without the key", async (status) => {
      const { failure, requests } = await ask(`${vendor}:some-model`, replyWith(status));
      expect(requests).toHaveLength(1);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(InfraError);
      expect(String(failure)).toContain(`${vendor}:some-model`);
      expect(inspect(failure, { depth: 9 })).not.toContain(KEY);
    });
  });

  it("is offered no tool that the vendor runs itself", async () => {
    for (const [vendor] of vendors) {
      const { requests } = await ask(`${vendor}:some-model`, replyWith(400));
      expect(requests[0]?.body).not.toMatch(/web_search|web_fetch|code_execution/);
      expect(requests[0]?.url).toMatch(/^https:/);
    }
  });
});
