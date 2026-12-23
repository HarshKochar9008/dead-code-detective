import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Accepted, ApiError, Settings } from "@dcd/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { secretState, setEnvValues } from "../src/settings.ts";
import { Bench, HOST } from "./bench.ts";

const KEY = "sk-ant-abcdefghijklmnopqrstuvwxyz1234";
const TOKEN = "github_pat_0123456789abcdefghijWXYZ";

let dir: string;
let env: NodeJS.ProcessEnv;
let bench: Bench;
const envFile = () => join(dir, ".env");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dcd-settings-"));
  writeFileSync(join(dir, ".env.example"), "# The token. Secret.\nGITHUB_TOKEN=\n# The model.\nMODEL=\nANTHROPIC_API_KEY=\n");
  env = { MODEL: "anthropic:claude-sonnet-5-5", ANTHROPIC_API_KEY: KEY };
  bench = new Bench({ settings: { envFile: envFile(), exampleFile: join(dir, ".env.example"), env } });
});

afterEach(async () => {
  await bench.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("setEnvValues", () => {
  it("replaces the line that sets a name, adds the ones that are missing, and keeps comments", () => {
    const text = "# Model\nMODEL=old\n#MODEL=commented\nOTHER=1";
    expect(setEnvValues(text, { MODEL: "anthropic:x", GITHUB_TOKEN: "t" })).toBe("# Model\nMODEL=anthropic:x\n#MODEL=commented\nOTHER=1\nGITHUB_TOKEN=t\n");
    expect(setEnvValues("", { MODEL: "a:b" })).toBe("MODEL=a:b\n");
  });
});

describe("secretState", () => {
  it("shows the last four characters of a long secret only", () => {
    expect(secretState("K", KEY)).toEqual({ name: "K", set: true, ending: "1234" });
    expect(secretState("K", "short")).toEqual({ name: "K", set: true, ending: null });
    expect(secretState("K", "  ")).toEqual({ name: "K", set: false, ending: null });
  });
});

describe("GET /api/settings", () => {
  it("says what is set without ever giving a secret", async () => {
    const response = await bench.api.inject({ url: "/api/settings", headers: { host: HOST } });
    expect(response.body).not.toContain(KEY);
    const settings = Settings.parse(JSON.parse(response.body));
    expect(settings.editable).toBe(true);
    expect(settings.model).toBe("anthropic:claude-sonnet-5-5");
    expect(settings.vendors).toContainEqual({ vendor: "openai", keyName: "OPENAI_API_KEY" });
    expect(settings.secrets).toContainEqual({ name: "ANTHROPIC_API_KEY", set: true, ending: "1234" });
    expect(settings.secrets).toContainEqual({ name: "GITHUB_TOKEN", set: false, ending: null });
  });
});

describe("POST /api/settings", () => {
  it("starts .env from the example, writes it for its owner only, and the API sees the values at once", async () => {
    const { message } = await bench.post("/api/settings", { model: "openai:gpt-5", secrets: { OPENAI_API_KEY: KEY, GITHUB_TOKEN: TOKEN } }, Accepted);
    expect(message).toContain("Restart the crew");
    expect(message).not.toContain(KEY);
    const text = readFileSync(envFile(), "utf8");
    expect(text).toContain("# The token. Secret.\nGITHUB_TOKEN=github_pat_0123456789abcdefghijWXYZ\n");
    expect(text).toContain("MODEL=openai:gpt-5\n");
    expect(text).toContain(`OPENAI_API_KEY=${KEY}\n`);
    expect(statSync(envFile()).mode & 0o777).toBe(0o600);
    expect(env.GITHUB_TOKEN).toBe(TOKEN);
    const settings = await bench.get("/api/settings", Settings);
    expect(settings.secrets).toContainEqual({ name: "GITHUB_TOKEN", set: true, ending: "WXYZ" });
  });

  it("keeps the rest of an existing .env, and removes a secret that is sent as null", async () => {
    writeFileSync(envFile(), "SHIFT_HOURS=3\nGITHUB_TOKEN=old\n");
    await bench.post("/api/settings", { secrets: { GITHUB_TOKEN: null } }, Accepted);
    expect(readFileSync(envFile(), "utf8")).toBe("SHIFT_HOURS=3\nGITHUB_TOKEN=\n");
  });

  it("refuses other settings, unknown vendors, values .env cannot hold and an empty save", async () => {
    const refused = async (body: object) => (await bench.post("/api/settings", body, ApiError, 400)).error;
    expect(await refused({ secrets: { SHIFT_HOURS: "99" } })).toContain("not SHIFT_HOURS");
    expect(await refused({ model: "acme:big" })).toContain("not supported");
    expect(await refused({ model: "no-colon" })).toContain("vendor:model");
    expect(await refused({ secrets: { GITHUB_TOKEN: "two words" } })).toContain("without spaces");
    expect(await refused({ secrets: { GITHUB_TOKEN: "a\nMODEL=evil:x" } })).toContain("without spaces");
    expect(await refused({})).toBe("There is nothing to save");
  });

  it("refuses a post from another site's page", async () => {
    const response = await bench.api.inject({
      method: "POST",
      url: "/api/settings",
      headers: { host: HOST, origin: "https://evil.example", "content-type": "application/json" },
      payload: JSON.stringify({ secrets: { GITHUB_TOKEN: TOKEN } }),
    });
    expect(response.statusCode).toBe(403);
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it("saves nothing where the API was started without a .env to write, as with fakes", async () => {
    const fakes = new Bench();
    try {
      expect((await fakes.get("/api/settings", Settings)).editable).toBe(false);
      expect((await fakes.post("/api/settings", { model: "openai:gpt-5" }, ApiError, 503)).error).toContain("Edit .env");
    } finally {
      await fakes.close();
    }
  });
});
