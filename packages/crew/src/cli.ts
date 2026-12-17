import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ActivityEvent } from "@dcd/contracts";
import { readWorkDir } from "@dcd/integrations";
import { openStore } from "@dcd/store";
import { type CrewConfig, readConfig } from "./config.ts";
import { extendDeps } from "./deps.ts";
import { FAKE_REPOS, fakeDeps, fakeWorld } from "./fake-crew.ts";
import { CrewRunningError, lockOwner } from "./lock.ts";
import { runCrew } from "./shift.ts";
import { realDelay } from "./time.ts";
import { messageOf } from "./workflows/steps.ts";

const FORCED_EXIT = 130;
const DEFAULT_STEP_MS = "3000";

const NOT_READY = [
  "The crew cannot do real work yet: its analysis, Tirion, GitHub and SonarQube parts are not built.",
  "To try it with fakes, which change nothing outside data-fakes/ and runs-fakes/, run: npm run crew -- --fakes",
].join("\n");

function readArgs(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { fakes: { type: "boolean", default: false }, "step-ms": { type: "string", default: DEFAULT_STEP_MS } },
  });
  const stepMs = Number(values["step-ms"]);
  if (!Number.isFinite(stepMs) || stepMs < 0) throw new Error("--step-ms must be a number of milliseconds");
  return { fakes: values.fakes, stepMs };
}

/** Aborts on SIGINT or SIGTERM. A second SIGINT ends the process without waiting for the current step. */
function stopSignal(): AbortSignal {
  const stop = new AbortController();
  const onSignal = (name: NodeJS.Signals) => {
    if (stop.signal.aborted && name === "SIGINT") process.exit(FORCED_EXIT);
    stop.abort();
    console.log("Stopping after the current step. Press Ctrl+C again to exit at once.");
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  return stop.signal;
}

const print = ({ ts, agent, repo, message }: ActivityEvent) => {
  console.log([ts, agent, repo, message].filter((part) => part !== undefined).join("  "));
};

async function runFakes(root: string, config: CrewConfig, stepMs: number): Promise<void> {
  const dataDir = join(root, "data-fakes");
  // Looked at before anything is written, so that a refused crew leaves no command for the one that runs.
  if (lockOwner(dataDir)) throw new CrewRunningError();
  console.log("Running with fakes: nothing here is real");
  const store = openStore(dataDir);
  try {
    if (!store.activeShift()) store.enqueueCommand("start", { repos: [...FAKE_REPOS] });
    const fakes = fakeDeps({ dir: join(dataDir, "fakes"), store, world: fakeWorld() });
    const deps = extendDeps(fakes, {
      now: () => new Date(),
      delay: realDelay,
      onStep: async (workflow, step) => {
        await fakes.onStep(workflow, step);
        await realDelay(stepMs);
      },
    });
    const runsDir = join(root, "runs-fakes");
    await runCrew({ dataDir, runsDir, deps, config, signal: stopSignal(), label: "fake", onEvent: print });
  } finally {
    store.close();
  }
}

/** Runs the crew until it is told to stop, and gives the exit code. Its folders are made inside `root`. */
export async function main(args: string[], env: NodeJS.ProcessEnv = process.env, root = process.cwd()): Promise<number> {
  try {
    const { fakes, stepMs } = readArgs(args);
    if (!fakes) {
      // The fakes check out nothing, so only real work needs this folder.
      readWorkDir(env);
      throw new Error(NOT_READY);
    }
    await runFakes(root, readConfig(env), stepMs);
    return 0;
  } catch (error) {
    console.error(messageOf(error));
    return 1;
  }
}
