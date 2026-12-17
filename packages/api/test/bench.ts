import type { z } from "zod";
import { readConfig } from "@dcd/crew";
import type { RepoConfig } from "@dcd/integrations";
import { type ApiOptions, createApi } from "../src/index.ts";
import { Records } from "../../crew/test/report-helpers.ts";
import { repo } from "../../crew/test/workflow-helpers.ts";

export const PORT = 4310;
export const HOST = `127.0.0.1:${PORT}`;
export const NOW = new Date("2026-12-17T20:00:00.000Z");
export const other = "owner/b";

const ago = (seconds: number): string => new Date(NOW.getTime() - seconds * 1_000).toISOString();

/** An API over a store that the test fills, at a time that stands still. */
export class Bench {
  readonly records = new Records();
  readonly store = this.records.store;
  readonly lines: string[] = [];
  repos: () => RepoConfig[] = () => [{ repo, branch: "main", sonarProject: "owner_a" }, { repo: other }];
  readonly options: ApiOptions;
  readonly api: ReturnType<typeof createApi>;

  constructor(extra: Partial<ApiOptions> = {}) {
    this.options = {
      store: this.store,
      config: readConfig({}),
      repos: () => this.repos(),
      port: PORT,
      now: () => NOW,
      log: (line) => this.lines.push(line),
      ...extra,
    };
    this.api = createApi(this.options);
  }

  /** The crew's last sign of life was this long ago. */
  beat(seconds: number): void {
    this.store.heartbeat(ago(seconds));
  }

  async get<T>(url: string, schema: z.ZodType<T>, status = 200): Promise<T> {
    return this.#read(await this.api.inject({ url, headers: { host: HOST } }), schema, status);
  }

  async post<T>(url: string, body: object | string, schema: z.ZodType<T>, status = 200): Promise<T> {
    const headers = { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" };
    const payload = typeof body === "string" ? body : JSON.stringify(body);
    return this.#read(await this.api.inject({ method: "POST", url, headers, payload }), schema, status);
  }

  /** Checks the status and the whole shape of an answer. */
  #read<T>(response: { statusCode: number; body: string }, schema: z.ZodType<T>, status: number): T {
    if (response.statusCode !== status) throw new Error(`Expected ${status}, got ${response.statusCode}: ${response.body}`);
    return schema.parse(JSON.parse(response.body));
  }

  async close(): Promise<void> {
    await this.api.close();
    this.records.close();
  }
}
