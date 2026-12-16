import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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

export interface Jobs {
  state(threadId: string): Promise<JobState>;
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

  async function run({ workflow, input, app, wake = false, ...runOptions }: Job): Promise<JobState> {
    const { threadId } = runOptions;
    // The state is read again before every attempt: whoever held the claim may have finished the job meanwhile, and
    // calling Omega on a finished job would run all of it again.
    for (let waited = 0; canRun(await state(threadId), wake); waited += retryMs) {
      try {
        await app.runWorkflow(workflow, input, { ...runOptions, checkpointer });
        break;
      } catch (error) {
        if (field(error, "code") !== CLAIM_REFUSED) throw error;
        if (waited + retryMs > giveUpMs) {
          throw new Error(`Job ${threadId} is still claimed by another process after ${waited} ms`, { cause: error });
        }
        await sleep(retryMs);
      }
    }
    return state(threadId);
  }

  return { state, run, close: () => store.close() };
}
