import { Outcome } from "@dcd/contracts";
import { InfraError, RefusedError } from "@dcd/integrations";
import {
  type JsonObject,
  type OmegaWorkflow,
  defineWorkflow,
  inputStep,
  isWorkflowInterrupt,
  outputStep,
  tool,
  toolStep,
  workflowEdge,
} from "@future-agi/omega-core";
import { z } from "zod";
import { BudgetError, type Deps } from "../deps.ts";
import { park } from "../jobs.ts";

const RETRY_WAITS_MS = [2_000, 8_000];

export type JobKind = "survey" | "investigate" | "cleanup";

export function threadId(kind: JobKind, repo: string, commit: string, key?: string): string {
  const id = `${kind}:${repo}@${commit}`;
  return key === undefined ? id : `${id}:${key}`;
}

/** Why a job goes straight to `record`. */
export const Ending = z.strictObject({ outcome: Outcome, reason: z.string() });
export type Ending = z.infer<typeof Ending>;

export interface StepContext<Input, State> {
  input: Input;
  /** What the earlier steps gave. Where two gave the same field, the later one counts. */
  state: State;
  /** Only `record` can see one, because it is the next step after it. */
  ending?: Ending;
  /**
   * Runs an operation up to three times while it throws InfraError, then parks the job as blocked. In a job that was
   * already woken in this step, it ends the job as blocked instead. A BudgetError also parks the job, as often as needed,
   * because waiting for the next shift is no failure.
   */
  attempt: <T>(operation: () => T | Promise<T>) => Promise<T>;
  /** As `park` in jobs.ts: it returns once the job was woken, whether or not anything changed. */
  park: (kind: "approval" | "blocked", reason: string) => void;
}

export type StepResult<State> = Partial<State> & { ending?: Ending };

export type Step<Input, State> = readonly [
  name: string,
  run: (context: StepContext<Input, State>) => StepResult<State> | Promise<StepResult<State>>,
];

export interface StatusChange<Input, State> extends Pick<StepContext<Input, State>, "input" | "state" | "ending"> {
  status: "working" | "parked-approval" | "parked-blocked";
  reason?: string;
}

export interface JobSpec<Input, State> {
  kind: JobKind;
  input: z.ZodType<Input>;
  /** Every field is optional, because no step has run at first. */
  state: z.ZodType<State>;
  steps: readonly Step<Input, State>[];
  /** The last step, whether or not the others were all run. What it returns is the job's output. */
  record(context: StepContext<Input, State>): JsonObject | Promise<JsonObject>;
  /** Told when a step starts and when it parks the job. */
  onStatus?(change: StatusChange<Input, State>): void;
}

class BlockedError extends Error {}

const Json = z.record(z.string(), z.json());
const StepOutput = z.strictObject({ data: Json, ending: Ending.exactOptional() });
const StepArguments = z.object({ input: z.json(), nodes: z.record(z.string(), z.unknown()) });
const FinishedNode = z.object({ content: StepOutput });

/** Takes a field that an earlier step must have given. */
export function need<State, Field extends keyof State>(state: State, field: Field): NonNullable<State[Field]> {
  const value = state[field];
  if (value === undefined || value === null) throw new Error(`No earlier step gave ${String(field)}`);
  return value;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function endingFor(error: unknown): Ending {
  const reason = messageOf(error);
  if (error instanceof BlockedError) return { outcome: "blocked", reason };
  if (error instanceof RefusedError) return { outcome: "patch-refused", reason };
  return { outcome: "error", reason };
}

/** Turns anything thrown into an ending: a step that throws would make Omega run the whole job again from the start. */
async function caught<T>(work: () => Promise<T>, onEnding: (ending: Ending) => T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isWorkflowInterrupt(error)) throw error;
    return onEnding(endingFor(error));
  }
}

async function withinBudget<T>(operation: () => T | Promise<T>, parkBlocked: (reason: string) => void): Promise<T> {
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof BudgetError)) throw error;
      // Comes back once in a job that was woken. If there is still no budget, the next round parks it again.
      parkBlocked(error.message);
    }
  }
}

async function attempt<T>(
  operation: () => T | Promise<T>,
  delay: Deps["delay"],
  parkBlocked: (reason: string) => void,
): Promise<T> {
  let reason = "";
  for (const wait of [...RETRY_WAITS_MS, undefined]) {
    try {
      return await withinBudget(operation, parkBlocked);
    } catch (error) {
      if (!(error instanceof InfraError)) throw error;
      reason = error.message;
      if (wait !== undefined) await delay(wait);
    }
  }
  parkBlocked(reason);
  // Still here, so this step was woken before, and the three attempts above were the ones that the wake was for.
  throw new BlockedError(reason);
}

function contextFor<Input, State>(d: Deps, spec: JobSpec<Input, State>, step: string, rawArguments: unknown) {
  const { input, nodes } = StepArguments.parse(rawArguments);
  const outputs = spec.steps.flatMap(([name]) => (name in nodes ? [FinishedNode.parse(nodes[name]).content] : []));
  const ending = outputs.at(-1)?.ending;
  const known = {
    input: spec.input.parse(input),
    state: spec.state.parse(Object.assign({}, ...outputs.map(({ data }) => data))),
    ...(ending && { ending }),
  };

  function parkJob(kind: "approval" | "blocked", reason: string): void {
    try {
      park(kind, reason);
    } catch (error) {
      if (isWorkflowInterrupt(error)) {
        spec.onStatus?.({ ...known, status: `parked-${kind}`, reason });
        d.watcher?.parked(step, kind, reason);
      }
      throw error;
    }
  }

  const context: StepContext<Input, State> = {
    ...known,
    park: parkJob,
    attempt: (operation) => attempt(operation, (ms) => d.delay(ms), (reason) => parkJob("blocked", reason)),
  };
  spec.onStatus?.({ ...known, status: "working" });
  return context;
}

/**
 * Makes a workflow that runs the steps in order and then `record`. A step that gives an ending, or throws, is followed
 * by `record` at once. So the workflow itself never fails because of something it depends on.
 */
export function defineJob<Input, State>(d: Deps, spec: JobSpec<Input, State>): OmegaWorkflow {
  const step = (
    name: string,
    next: string | undefined,
    run: (context: StepContext<Input, State>) => Promise<JsonObject>,
    onEnding: (ending: Ending) => JsonObject,
  ) =>
    toolStep(
      name,
      tool({
        name: `${spec.kind}_${name}`,
        description: `Step ${name} of ${spec.kind}`,
        inputSchema: { type: "object" },
        annotations: { idempotent: true },
        execute: async (rawArguments: JsonObject) => {
          d.watcher?.started(name);
          const output = await caught(async () => {
            await d.onStep?.(spec.kind, name);
            return run(contextFor(d, spec, name, rawArguments));
          }, onEnding);
          d.watcher?.finished(name, output, "ending" in output ? "record" : next);
          return output;
        },
      }),
      { arguments: { input: "{{input}}", nodes: "{{nodes}}" } },
    );

  const names = spec.steps.map(([name]) => name);
  const steps = spec.steps.map(([name, run], i) =>
    step(
      name,
      names[i + 1] ?? "record",
      async (context) => {
        const { ending, ...data } = await run(context);
        return Json.parse({ data, ...(ending && { ending }) });
      },
      (ending) => ({ data: {}, ending }),
    ),
  );
  const edges = names.flatMap((name, i) => {
    const path = "output.content.ending";
    const next = names[i + 1];
    if (next === undefined) return [workflowEdge(name, "record")];
    return [
      workflowEdge(name, next, { condition: { path, exists: false } }),
      workflowEdge(name, "record", { condition: { path, exists: true } }),
    ];
  });

  return defineWorkflow({
    id: spec.kind,
    name: spec.kind,
    steps: [
      inputStep("in"),
      ...steps,
      step(
        "record",
        undefined,
        async (context) => spec.record(context),
        (ending) => ending,
      ),
      outputStep("out", { inputFrom: "nodes.record.content" }),
    ],
    edges: [workflowEdge("in", names[0] ?? "record"), ...edges, workflowEdge("record", "out")],
  });
}
