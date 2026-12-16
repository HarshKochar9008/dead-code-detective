import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentWorkflowStreamEventKind,
  createOmega,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
} from "@future-agi/omega-core";
import { type Job, park } from "../src/index.ts";

export const threadId = "cleanup:owner/a@abc123:u1";

export type Step = "one" | "two" | "three";
export type ParkKind = Parameters<typeof park>[0];

/** What a child process is told to do, as JSON in its second argument. */
export interface ChildScript {
  hangIn?: Step;
  failIn?: Step;
  drainIn?: Step;
  /** Step "two" waits for a decision, parked as this kind. */
  parkAs?: ParkKind;
  /** The child kills itself at the first event of this kind. */
  killOn?: AgentWorkflowStreamEventKind;
  wake?: boolean;
}

export const callsFile = (dir: string) => join(dir, "calls");
export const decisionFile = (dir: string) => join(dir, "decision");

export function waitForDecision(dir: string, kind: ParkKind): void {
  while (!existsSync(decisionFile(dir))) park(kind, "nobody has decided yet");
}

/** A job of three tools. Each call is added to a file first, then the step's own action runs. */
export function threeToolJob(dir: string, actions: Partial<Record<Step, () => unknown>> = {}): Job {
  const step = (name: Step) =>
    toolStep(
      name,
      tool({
        name,
        description: `Step ${name}`,
        inputSchema: {},
        annotations: { idempotent: true },
        execute: async () => {
          appendFileSync(callsFile(dir), `${name}\n`);
          await actions[name]?.();
          return { step: name, pid: process.pid };
        },
      }),
      { arguments: {} },
    );
  const workflow = defineWorkflow({
    id: "three-tools",
    name: "Three tools",
    steps: [inputStep("in"), step("one"), step("two"), step("three"), outputStep("out", { inputFrom: "nodes.one.content" })],
  });
  return { threadId, workflow, input: { unit: "u1" }, app: createOmega() };
}
