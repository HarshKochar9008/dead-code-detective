import { TIRION_BIN } from "@dcd/integrations";
import { z } from "zod";

/** The longest shift, in hours. */
export const MAX_SHIFT_HOURS = 24;

const Count = z.coerce.number().int().nonnegative();
/** A path like `./tirion` would name a file of the repository that Tirion runs in. */
const Program = z.string().regex(/^(?:\/.*|[^/]+)$/, "must be a name on PATH or an absolute path");

export const CrewConfig = z.strictObject({
  shiftHours: z.coerce.number().positive().max(MAX_SHIFT_HOURS).default(7),
  maxModelCalls: Count.default(400),
  maxTirionRuns: Count.default(40),
  maxOpenPrs: Count.default(10),
  tirionBin: Program.default("tirion"),
  tirionTimeoutS: Count.positive().default(600),
  maxTirionRequests: Count.positive().default(25),
  crewEmail: z.email().default("noreply@dead-code-detective.invalid"),
  sonarHost: z.url({ protocol: /^https?$/ }).default("https://sonarcloud.io"),
});
export type CrewConfig = z.infer<typeof CrewConfig>;

/** Only `TIRION_BIN` starts with TIRION_. Tirion is given every other variable that does. */
const ENV_NAMES: Record<keyof CrewConfig, string> = {
  shiftHours: "SHIFT_HOURS",
  maxModelCalls: "MAX_MODEL_CALLS",
  maxTirionRuns: "MAX_TIRION_RUNS",
  maxOpenPrs: "MAX_OPEN_PRS",
  tirionBin: TIRION_BIN,
  tirionTimeoutS: "CLEANER_TIMEOUT_S",
  maxTirionRequests: "CLEANER_MAX_REQUESTS",
  crewEmail: "CREW_EMAIL",
  sonarHost: "SONAR_HOST",
};

/** Reads the limits from the environment. One that is missing or empty gets its default from `.env.example`. */
export function readConfig(env: NodeJS.ProcessEnv): CrewConfig {
  const given = Object.entries(ENV_NAMES).flatMap(([field, name]) => {
    const value = env[name]?.trim();
    return value ? [[field, value]] : [];
  });
  const result = CrewConfig.safeParse(Object.fromEntries(given));
  if (result.success) return result.data;
  const problems = result.error.issues.map(({ path, message }) => {
    const field = CrewConfig.keyof().safeParse(path[0]).data;
    return `${field ? ENV_NAMES[field] : "settings"}: ${message}`;
  });
  throw new Error(`These settings are not valid. ${problems.join(". ")}`);
}
