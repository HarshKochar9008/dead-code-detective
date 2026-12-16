import { join } from "node:path";
import {
  type AgentWorkflowRunOutput,
  type AgentWorkflowStreamEventHandler,
  type JsonObject,
  type OmegaApp,
  type OmegaWorkflow,
  SqliteWorkflowRunStore,
  createWorkflowCheckpointer,
  workflowInterrupt,
} from "@future-agi/omega-core";
import { realDelay } from "./time.ts";

const CLAIM_LEASE_MS = 10_000;
const CLAIM_REFUSED = "workflow_run_claim_refused";

export type JobState =
  | "new"
  | "interrupted"
  | "paused"
  | "parked-approval"
  | "parked-blocked"
  | "finished"
  | "failed";

export interface Job {
  threadId: string;
  workflow: OmegaWorkflow;
  /** An interrupted or paused job must be given its original input again. */
  input: JsonObject;
  app: OmegaApp;
  /** Once aborted, the current step finishes and the job is paused. */
  drain?: AbortSignal;
  onEvent?: AgentWorkflowStreamEventHandler;
  /** Also run the job if it is parked. Makes no difference in any other state. */
  wake?: boolean;
}

export interface JobsOptions {
  /** The wait between attempts to take over a job that another process has claimed. */
  retryMs?: number;
  /** The longest total wait. Keep it above the 10 seconds after which a dead process loses its claim. */
  giveUpMs?: number;
}

export interface UnfinishedJob {
  threadId: string;
  workflowId: string;
  /** What the job was started with. */
  input: unknown;
  state: JobState;
  /** The step it waits in, or that runs next. */
  nextStep: string;
}

export interface Jobs {
  state(threadId: string): Promise<JobState>;
  /** Every job that was started and has neither finished nor failed, oldest first. */
  unfinished(): Promise<UnfinishedJob[]>;
  /** Starts or continues the job if its state allows it, and gives the state it ends in. */
  run(job: Job): Promise<JobState>;
  close(): void;
}

/**
 * Parks the job of the tool that calls this. Waking the job runs that tool again from the top, and this call then
 * returns whether or not anything changed, so call it in a loop: `while (!decision()) park("approval", "...")`.
 */
export function park(kind: "approval" | "blocked", reason: string): void {
  workflowInterrupt({ kind, reason });
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

function waitingState(run: AgentWorkflowRunOutput): JobState {
  // Omega saves a parked run twice, first without its output. After a kill in between, only the step has the reason.
  const waiting = field(run.output, "waiting") ?? run.steps.findLast((step) => step.status === "waiting")?.waiting;
  if (field(waiting, "kind") === "breakpoint") return "paused";
  const reason = field(field(waiting, "input"), "kind");
  return reason === "approval" || reason === "blocked" ? `parked-${reason}` : "failed";
}

function stateOf(run: AgentWorkflowRunOutput | undefined): JobState {
  if (!run) return "new";
  if (run.status === "succeeded") return "finished";
  if (run.status === "waiting") return waitingState(run);
  // Omega also stores a run as failed while it is under way; only a real failure ends with a failed checkpoint.
  return run.status === "failed" && run.checkpoints.at(-1)?.phase !== "failed" ? "interrupted" : "failed";
}

function canRun(state: JobState, wake: boolean): boolean {
  return state === "new" || state === "interrupted" || state === "paused" || (wake && state.startsWith("parked-"));
}

/** Opens `dir/omega.sqlite`, creating the folder and the file if they are missing. */
export async function openJobs(dir: string, options: JobsOptions = {}): Promise<Jobs> {
  const { retryMs = 2_000, giveUpMs = 20_000 } = options;
  const store = await SqliteWorkflowRunStore.open(join(dir, "omega.sqlite"));
  const checkpointer = createWorkflowCheckpointer({ store, claimLeaseMs: CLAIM_LEASE_MS });

  async function state(threadId: string): Promise<JobState> {
    const [record] = await store.listByThread(threadId, { limit: 1 });
    return stateOf(record?.run);
  }

  async function unfinished(): Promise<UnfinishedJob[]> {
    // A job that is under way, or was killed, is stored as failed.
    const records = [...(await store.list("waiting")), ...(await store.list("failed"))];
    return records
      .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .flatMap(({ run, input, workflowId, metadata }) => {
        const threadId = metadata?.threadId;
        const state = stateOf(run);
        if (typeof threadId !== "string" || state === "failed") return [];
        const nextStep = run.checkpoints.at(-1)?.nextNodeIds[0] ?? "";
        return [{ threadId, workflowId, input: input.input, state, nextStep }];
      });
  }

  async function run({ workflow, input, app, wake = false, ...runOptions }: Job): Promise<JobState> {
    const { threadId, drain } = runOptions;
    let waited = 0;
    // The state is read again before every attempt: whoever held the claim may have finished the job meanwhile, and
    // calling Omega on a finished job would run all of it again.
    while (canRun(await state(threadId), wake)) {
      try {
        await app.runWorkflow(workflow, input, { ...runOptions, checkpointer });
        break;
      } catch (error) {
        if (field(error, "code") !== CLAIM_REFUSED) throw error;
        if (waited + retryMs > giveUpMs) {
          throw new Error(`Job ${threadId} is still claimed by another process after ${waited} ms`, { cause: error });
        }
        await realDelay(retryMs, drain);
        if (drain?.aborted) break;
        waited += retryMs;
      }
    }
    return state(threadId);
  }

  return { state, unfinished, run, close: () => store.close() };
}
