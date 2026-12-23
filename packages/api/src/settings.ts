import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type Settings, SettingsRequest } from "@dcd/contracts";
import { VENDORS } from "@dcd/crew";
import type { FastifyInstance } from "fastify";
import { HttpError, readInput } from "./http-error.ts";

/** Where .env is, and the environment the API reads, which a save brings up to date so the setup check sees it at once. */
export interface SettingsOptions {
  envFile: string;
  /** Copied to start .env when there is none, so the file keeps its comments. */
  exampleFile: string;
  env: NodeJS.ProcessEnv;
}

const GITHUB_TOKEN = "GITHUB_TOKEN";
const SECRET_NAMES: readonly string[] = [GITHUB_TOKEN, ...Object.values(VENDORS)];
/** Shorter keys show no ending: four characters would be too much of them. */
const SHOWN_FROM_LENGTH = 20;
const NOT_HERE = "Settings cannot be saved from this API. Edit .env and restart the crew and the API";

/** Puts each value on the first line that sets that name, or adds a line at the end. Comments and other lines stay. */
export function setEnvValues(text: string, values: Record<string, string>): string {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  for (const [name, value] of Object.entries(values)) {
    const at = lines.findIndex((line) => line.startsWith(`${name}=`));
    if (at === -1) lines.push(`${name}=${value}`);
    else lines[at] = `${name}=${value}`;
  }
  return `${lines.join("\n")}\n`;
}

/** Whether a secret is set, and its last four characters if it is long enough. */
export function secretState(name: string, value: string | undefined): Settings["secrets"][number] {
  const trimmed = value?.trim() ?? "";
  return { name, set: trimmed !== "", ending: trimmed.length >= SHOWN_FROM_LENGTH ? trimmed.slice(-4) : null };
}

export function settingsView(options: SettingsOptions | undefined, env: NodeJS.ProcessEnv): Settings {
  return {
    editable: options !== undefined,
    model: env.MODEL?.trim() || null,
    vendors: Object.entries(VENDORS).map(([vendor, keyName]) => ({ vendor, keyName })),
    secrets: SECRET_NAMES.map((name) => secretState(name, env[name])),
  };
}

/** Checks the names and the model, and gives the lines to write. A removed secret is written empty. */
export function valuesToSave(request: SettingsRequest): Record<string, string> {
  const unknown = Object.keys(request.secrets).filter((name) => !SECRET_NAMES.includes(name));
  if (unknown.length > 0) throw new HttpError(400, `Only ${SECRET_NAMES.join(", ")} can be saved here, not ${unknown.join(", ")}`);
  const vendor = request.model?.split(":")[0];
  if (vendor !== undefined && !Object.hasOwn(VENDORS, vendor)) {
    throw new HttpError(400, `MODEL names a vendor that is not supported. Use one of ${Object.keys(VENDORS).join(", ")}`);
  }
  const values: Record<string, string> = Object.fromEntries(Object.entries(request.secrets).map(([name, value]) => [name, value ?? ""]));
  if (request.model !== undefined) values.MODEL = request.model;
  if (Object.keys(values).length === 0) throw new HttpError(400, "There is nothing to save");
  return values;
}

/** Writes .env in one go, readable by its owner only, so a failure halfway leaves the old file. */
function writeEnv({ envFile, exampleFile }: SettingsOptions, values: Record<string, string>): void {
  let text = "";
  if (existsSync(envFile)) text = readFileSync(envFile, "utf8");
  else if (existsSync(exampleFile)) text = readFileSync(exampleFile, "utf8");
  const temporary = `${envFile}.tmp`;
  writeFileSync(temporary, setEnvValues(text, values), { mode: 0o600 });
  renameSync(temporary, envFile);
}

/**
 * GET /api/settings says what is set; POST /api/settings saves into .env. No answer ever holds a secret. The API's guard
 * already lets only this computer's own page post, so another site cannot change a key.
 */
export function addSettingsRoutes(app: FastifyInstance, options: SettingsOptions | undefined): void {
  const env = options?.env ?? process.env;
  app.get("/api/settings", () => settingsView(options, env));
  app.post("/api/settings", ({ body }) => {
    if (!options) throw new HttpError(503, NOT_HERE);
    const values = valuesToSave(readInput(SettingsRequest, body));
    writeEnv(options, values);
    for (const [name, value] of Object.entries(values)) options.env[name] = value;
    const names = Object.keys(values).join(", ");
    return { message: `Saved ${names} in .env. Restart the crew so that it uses them; the setup check uses them now.` };
  });
}
