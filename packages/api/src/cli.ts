import { once } from "node:events";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { FAKE_REPOS, readConfig } from "@dcd/crew";
import { readRepos } from "@dcd/integrations";
import { openStore } from "@dcd/store";
import { z } from "zod";
import { startApi } from "./server.ts";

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

async function serve(fakes: boolean, env: NodeJS.ProcessEnv, root: string): Promise<void> {
  const port = readPort(env);
  const config = readConfig(env);
  const store = openStore(join(root, fakes ? "data-fakes" : "data"));
  try {
    const repos = fakes ? () => FAKE_REPOS.map((repo) => ({ repo })) : () => readRepos(join(root, "repos.json"));
    const app = await startApi({ store, config, repos, port, fakes, webDir: WEB_DIR });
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
