import { InfraError, type RepoFiles, isEnvFile } from "@dcd/integrations";
import {
  type ModelProvider,
  OmegaFinalResponseRequiredError,
  createOmega,
  isRetryableModelError,
} from "@future-agi/omega-core";
import { z } from "zod";
import { AGENT_LIMITS } from "../agents.ts";
import { BudgetError, type Deps } from "../deps.ts";
import { onlyGenerate } from "../model.ts";
import { messageOf } from "./steps.ts";
import { untrusted } from "./untrusted.ts";

const EnvRef = z.object({ path: z.string().refine(isEnvFile), line: z.number(), text: z.string() });

/** An environment file may hold secrets, so the model is told where the match is and not what it says. */
function withoutSecrets(_name: string, value: unknown): unknown {
  const { data } = EnvRef.safeParse(value);
  return data ? { ...data, text: "(hidden, because it is in an environment file)" } : value;
}

/** Puts repository text after the task, marked as data. */
export function promptWith(task: string, data: Record<string, unknown>): string {
  const text = Object.entries(data)
    .map(([label, value]) => `${label}:\n${typeof value === "string" ? value : JSON.stringify(value, withoutSecrets, 2)}`)
    .join("\n\n");
  return `${task}\n${untrusted(text)}`;
}

/** Counts every request where it is made, so also those between an agent's tool calls. */
function counted(provider: ModelProvider, d: Deps): ModelProvider {
  return onlyGenerate(provider, (request) => {
    d.onUse?.("model");
    return provider.generate(request);
  });
}

async function answerOf(d: Deps, who: keyof Deps["agents"], prompt: string, files?: RepoFiles): Promise<string> {
  const agent = d.agents[who];
  const app = createOmega({
    agents: [agent],
    providers: d.providers.map((provider) => counted(provider, d)),
    askAgents: false,
    // The caller counts and spaces the attempts, so Omega must not add its own.
    modelRetry: false,
    maxTurns: AGENT_LIMITS.turns,
  });
  const timeMs = d.agentTimeMs ?? AGENT_LIMITS.timeMs;
  const signal = AbortSignal.timeout(timeMs);
  try {
    const limits = { signal, maxToolCalls: AGENT_LIMITS.toolCalls };
    const { content } = await app.run(agent.spec.id, prompt, { ...limits, ...(files && { runContext: files }) });
    return typeof content === "string" ? content : JSON.stringify(content);
  } catch (error) {
    if (error instanceof BudgetError || error instanceof InfraError) throw error;
    // The model worked but said nothing usable, which is an answer that the next step cannot read.
    if (error instanceof OmegaFinalResponseRequiredError) return "";
    if (signal.aborted) throw new InfraError(`The ${who} took longer than its limit of ${timeMs / 1000} s`);
    if (isRetryableModelError(error)) throw new InfraError(messageOf(error), { cause: error });
    throw error;
  }
}

/**
 * Asks one agent one question, with no memory of earlier ones, and gives its answer as it is. While it works, its tools
 * read a checkout of `commit` that is made for this question only.
 */
export function ask(
  d: Deps,
  who: keyof Deps["agents"],
  prompt: string,
  { repo, commit }: { repo: string; commit: string },
): Promise<string> {
  if (!d.withFiles) return answerOf(d, who, prompt);
  return d.withFiles(repo, commit, (files) => answerOf(d, who, prompt, files));
}

function withoutFence(answer: string): string {
  const lines = answer.trim().split("\n");
  const isFenced = lines.length > 2 && /^```(?:json)?$/.test(lines[0] ?? "") && lines.at(-1) === "```";
  return isFenced ? lines.slice(1, -1).join("\n") : answer;
}

/** Gives null unless the whole answer is one valid object. Nothing is picked out of surrounding text. */
export function parseAnswer<T>(schema: z.ZodType<T>, answer: string): T | null {
  try {
    return schema.parse(JSON.parse(withoutFence(answer)));
  } catch {
    return null;
  }
}
