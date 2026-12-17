import type { Decision, UnitRow } from "@dcd/contracts";
import type { Store } from "@dcd/store";

export type DecisionResult =
  | { status: "unknown" }
  | { status: "not-waiting"; unit: UnitRow }
  | { status: "applied" | "already-decided"; unit: UnitRow; current: Decision };

/** Records what a person decided about a change that waits for it. The first decision on a change stays. */
export function decideUnit(store: Store, key: string, decision: Decision, now: Date): DecisionResult {
  const unit = store.unit(key);
  if (!unit) return { status: "unknown" };
  if (store.decision(key) === undefined && unit.state !== "parked-approval") return { status: "not-waiting", unit };
  const { applied, current } = store.decide(key, decision, now.toISOString());
  return { status: applied ? "applied" : "already-decided", unit, current };
}

/** The result for people. */
export function decisionText(key: string, result: DecisionResult): string {
  if (result.status === "unknown") return `There is no change with the key ${key}`;
  const what = `The change to ${result.unit.path} in ${result.unit.repo}`;
  if (result.status === "not-waiting") return `${what} does not wait for a decision`;
  if (result.status === "already-decided") return `${what} was already ${result.current}, and the first decision stays`;
  return `${what} is ${result.current}. The crew acts on that when it runs and has finished its current step`;
}
