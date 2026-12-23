import { z } from "zod";

/** A secret as the dashboard sees it: whether it is set, and its last four characters to tell keys apart. Never the value. */
export const SecretState = z.strictObject({
  name: z.string(),
  set: z.boolean(),
  ending: z.string().nullable(),
});

/** The settings the dashboard can save into .env: the model, its vendor's key and the GitHub token. */
export const Settings = z.strictObject({
  /** False where the API cannot write .env, as with fakes: the form then only says how to edit the file. */
  editable: z.boolean(),
  /** MODEL as written, vendor:model. It is not a secret. */
  model: z.string().nullable(),
  /** The vendors MODEL may name, and the setting of each one's key. */
  vendors: z.array(z.strictObject({ vendor: z.string(), keyName: z.string() })),
  secrets: z.array(SecretState),
});
export type Settings = z.infer<typeof Settings>;

/** A value that .env can hold on one line without quotes: printable, no spaces, quotes, # or backslash. */
const PlainValue = z
  .string()
  .trim()
  .min(1, "may not be empty")
  .max(500, "is too long")
  .regex(/^[!$-&(-[\]-~]+$/, "may hold only letters, digits and signs, without spaces, quotes, # or \\");

/**
 * What to save. `secrets` names each setting to write, with null to remove it. Only GITHUB_TOKEN and the vendors' keys are
 * accepted; the API checks the names.
 */
export const SettingsRequest = z.strictObject({
  model: PlainValue.regex(/^[a-z]+:\S+$/, "must be vendor:model").exactOptional(),
  secrets: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), PlainValue.nullable()).default({}),
});
export type SettingsRequest = z.infer<typeof SettingsRequest>;
