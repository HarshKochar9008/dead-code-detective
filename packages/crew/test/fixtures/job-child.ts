import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openJobs } from "../../src/index.ts";
import { type ChildScript, type Step, threeToolJob, waitForDecision } from "../helpers.ts";

const ONE_HOUR_MS = 3_600_000;

const [dir = "", json = "{}"] = process.argv.slice(2);
const script = JSON.parse(json) as ChildScript;
const drain = new AbortController();

async function act(step: Step): Promise<void> {
  if (script.hangIn === step) {
    console.log("hanging");
    await sleep(ONE_HOUR_MS);
  }
  if (script.failIn === step) throw new Error(`step ${step} broke`);
  if (script.drainIn === step) drain.abort();
  if (script.parkAs && step === "two") waitForDecision(dir, script.parkAs);
}

const jobs = await openJobs(join(dir, "data"));
const state = await jobs.run({
  ...threeToolJob(dir, { one: () => act("one"), two: () => act("two"), three: () => act("three") }),
  drain: drain.signal,
  wake: script.wake ?? false,
  onEvent: (event) => {
    if (event.kind === script.killOn) process.kill(process.pid, "SIGKILL");
  },
});
jobs.close();
console.log(state);
