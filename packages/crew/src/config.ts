import { z } from "zod";

/** The longest shift, in hours. */
export const MAX_SHIFT_HOURS = 24;

const Count = z.coerce.number().int().nonnegative();

export const CrewConfig = z.strictObject({
  shiftHours: z.coerce.number().positive().max(MAX_SHIFT_HOURS).default(7),
  maxModelCalls: Count.default(400),
  maxTirionRuns: Count.default(40),
  maxOpenPrs: Count.default(10),
});
export type CrewConfig = z.infer<typeof CrewConfig>;

const ENV_NAMES: Record<keyof CrewConfig, string> = {
  shiftHours: "SHIFT_HOURS",
  maxModelCalls: "MAX_MODEL_CALLS",
  maxTirionRuns: "MAX_TIRION_RUNS",
  maxOpenPrs: "MAX_OPEN_PRS",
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
