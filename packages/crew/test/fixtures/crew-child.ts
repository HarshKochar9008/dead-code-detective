import { join } from "node:path";
import { openStore } from "@dcd/store";
import { extendDeps, fakeDeps, runCrew } from "../../src/index.ts";
import { type CrewScript, STEP_WAITS, worldOf } from "../night.ts";
import { later, repo } from "../workflow-helpers.ts";

/** Runs a whole night in its own process, as fast as the fakes allow, and exits when there is nothing left to do. */
const [dir = "", json = "{}"] = process.argv.slice(2);
const script = JSON.parse(json) as CrewScript;
const dataDir = join(dir, "data");
const store = openStore(dataDir);
const done = new AbortController();
const onHang = () => console.log("hanging");
const fakes = fakeDeps({ dir: join(dir, "fakes"), store, world: worldOf(script.symbol), onHang });

/** What people do once the crew waits. It reads only what is stored, so it goes on after a kill as well. */
function act(): void {
  const waiting = store.units({ state: "parked-approval" }).filter(({ key }) => store.decision(key) === undefined);
  if (waiting.length === 0) done.abort();
  for (const { key } of waiting) {
    if (script.hangOnApproval) fakes.hangIn("cleanup.await_approval");
    store.decide(key, "approved", fakes.now().toISOString());
  }
}

if (store.shifts().length === 0) store.enqueueCommand("start", { repos: [repo] });
if (script.main) fakes.moveMain(script.main);
if (script.hangIn) fakes.hangIn(script.hangIn);

await runCrew({
  dataDir,
  runsDir: join(dir, "runs"),
  signal: done.signal,
  deps: extendDeps(fakes, {
    onStep: async (workflow, step) => {
      if (script.moveMain && step === "audit") fakes.moveMain(later);
      await fakes.onStep(workflow, step);
    },
    delay: async (ms) => {
      await fakes.delay(ms);
      if (!STEP_WAITS.includes(ms)) act();
    },
  }),
});
store.close();
