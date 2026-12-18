import type { Integrations, RepoConfig, WithFiles } from "@dcd/integrations";
import type { UseKind } from "@dcd/store";
import type { JsonObject, ModelProvider, OmegaAgent } from "@future-agi/omega-core";

/** Told, inside the step, about every step of a job. */
export interface StepWatcher {
  /** Before the step does anything. */
  started(step: string): void;
  /** After the step's work, and before Omega saves what it gave. `next` is missing after the last step. */
  finished(step: string, output: JsonObject, next: string | undefined): void;
  /** Instead of `finished`, when the step parks its job. It starts again from its top later. */
  parked(step: string, kind: "approval" | "blocked", reason: string): void;
}

/** This shift may make no more requests or runs of some kind. The job waits for the next shift. */
export class BudgetError extends Error {
  override name = "BudgetError";
}

/** Everything the workflows need from outside. */
export interface Deps extends Integrations {
  agents: { investigator: OmegaAgent; auditor: OmegaAgent };
  /** The model providers that the agents name. */
  providers: readonly ModelProvider[];
  /** Checks out the commit that an agent may read. Without it the agents' tools have nothing to read. */
  withFiles?: WithFiles;
  /** The longest run of an agent, instead of the one in `AGENT_LIMITS`. */
  agentTimeMs?: number;
  watcher?: StepWatcher;
  /** Called just before each request to a model and each run of Tirion. A BudgetError from it prevents that one. */
  onUse?(kind: UseKind): void;
  /** Whether the crew has been told to stop, so a step should not go on waiting. */
  isStopping?(): boolean;
  /**
   * Reads repos.json again before a shift begins, so that a repository listed after the crew started can be chosen.
   * Adds new entries and updates the others; none is removed, as work may still refer to it. Gives the list.
   * Without it, as with fakes, any repository may be chosen.
   */
  reloadRepos?(): readonly RepoConfig[];
}

/** The same dependencies with some of them replaced. The others still run as methods of the original object. */
export function extendDeps(deps: Deps, extra: Partial<Deps>): Deps {
  return new Proxy(deps, {
    get(target, name): unknown {
      if (Object.hasOwn(extra, name)) return Reflect.get(extra, name) as unknown;
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
}
