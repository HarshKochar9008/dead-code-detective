import { InfraError } from "@dcd/integrations";
import { type ModelProvider, createProviderFromModel, isRetryableModelError } from "@future-agi/omega-core";
import { messageOf } from "./workflows/steps.ts";

/** The vendors that MODEL may name, and where each one's key is. Every name ends in _KEY, so the log removes its value. */
export const VENDORS = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  xai: "XAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  mistral: "MISTRAL_API_KEY",
} as const;

const IDLE_MS = 120_000;
const TOTAL_MS = 240_000;
const MAX_MESSAGE = 500;

export interface ModelChoice {
  /** As in MODEL: `vendor:model`. */
  id: string;
  key: string;
}

export interface ModelOptions {
  fetch?: typeof fetch;
  /** The longest silence during one request. */
  idleMs?: number;
  /** The longest time for one request with its answer. */
  totalMs?: number;
}

const isVendor = (name: string): name is keyof typeof VENDORS => Object.hasOwn(VENDORS, name);

/** Reads MODEL and the key that it needs. The errors name a setting and never repeat its value, which may be a key. */
export function readModel(env: NodeJS.ProcessEnv): ModelChoice {
  const id = env.MODEL?.trim() ?? "";
  if (id === "") throw new Error("MODEL is not set. Write it as vendor:model");
  const [, vendor, model] = /^([a-z]+):(\S+)$/.exec(id) ?? [];
  if (vendor === undefined || model === undefined) throw new Error("MODEL must be vendor:model");
  if (!isVendor(vendor)) {
    throw new Error(`MODEL names a vendor that is not supported. Use one of ${Object.keys(VENDORS).join(", ")}`);
  }
  const key = env[VENDORS[vendor]]?.trim() ?? "";
  if (key === "") throw new Error(`${VENDORS[vendor]} is not set, and the vendor in MODEL needs it`);
  return { id, key };
}

/** Without the original as its cause, because some vendors repeat the key in their answer. */
function readableError(error: unknown, { id, key }: ModelChoice): Error {
  const message = `The model ${id} failed: ${messageOf(error)}`.replaceAll(key, "[redacted]").slice(0, MAX_MESSAGE);
  return isRetryableModelError(error) ? new InfraError(message) : new Error(message);
}

/**
 * The provider of Omega for a model. One call is exactly one request: the caller counts and repeats them. So Omega's
 * retries are off, and so is the format that it would ask for again without when the vendor refuses it.
 */
export function createModel(choice: ModelChoice, options: ModelOptions = {}): ModelProvider {
  const { id, key } = choice;
  const { fetch, idleMs = IDLE_MS, totalMs = TOTAL_MS } = options;
  const provider = createProviderFromModel(id, {
    apiKey: key,
    // Nothing else in our environment may change where requests go.
    env: {},
    retry: false,
    nativeStructuredOutput: false,
    providerDefaults: false,
    timeoutMs: idleMs,
    totalTimeoutMs: totalMs,
    ...(fetch && { fetch }),
  });
  return onlyGenerate(provider, async (request) => {
    try {
      return await provider.generate(request);
    } catch (error) {
      throw readableError(error, choice);
    }
  });
}

/** The same model, whose every request goes through `generate`. Omega would prefer `stream` where there is one. */
export function onlyGenerate(provider: ModelProvider, generate: ModelProvider["generate"]): ModelProvider {
  const { id, supports, capabilities, limits } = provider;
  return { id, supports, ...(capabilities && { capabilities }), ...(limits && { limits }), generate };
}
