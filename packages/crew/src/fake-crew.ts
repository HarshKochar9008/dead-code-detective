import { type Candidate, type Confidence, findingKey } from "@dcd/contracts";
import { type FakeWorld, Fakes, type FakesOptions } from "@dcd/integrations";
import { type ModelProvider, agent } from "@future-agi/omega-core";
import type { Deps } from "./deps.ts";

const OPINION = { summary: "The fake model found no use", objections: [], cap: null };
const APPROVAL = { approved: true, reasons: ["the fake auditor approves everything"] };

/** A model that always gives the same answer. Its calls are recorded, and can fail or hang, like those of the fakes. */
function fakeModel(fakes: Fakes, name: string, answer: unknown): ModelProvider {
  return {
    id: `fake-${name}`,
    supports: ["text"],
    generate: async () => ({ content: await fakes.call(name, [], () => JSON.stringify(answer)) }),
  };
}

/** Starts the id of every shift with fakes, and marks each of its events. */
export const FAKE_LABEL = "fake";

export const isFakeShift = (shiftId: string): boolean => shiftId.startsWith(`${FAKE_LABEL}-`);

/** Everything a crew needs, all of it fake and kept in one folder. */
export function fakeDeps(options: FakesOptions): Fakes & Deps {
  const fakes = new Fakes(options);
  const agentNamed = (name: string) => {
    return agent({ name, model: `fake-${name}`, instructions: "Answer in JSON.", tools: [] });
  };
  return Object.assign(fakes, {
    agents: { investigator: agentNamed("investigator"), auditor: agentNamed("auditor") },
    providers: [fakeModel(fakes, "investigator", OPINION), fakeModel(fakes, "auditor", APPROVAL)],
  });
}

const FAKE_COMMIT = "fa4e".repeat(10);
export const FAKE_REPOS: readonly string[] = ["fake-owner/fake-one", "fake-owner/fake-two"];

const use = { path: "src/fake-user.ts", line: 1, text: "fake use" };
const LOOKS = { high: {}, medium: { testOnly: true }, low: { unresolved: [use] }, kept: { compilerRefs: [use] } };

function fakeCandidate(kind: Confidence | "kept", number: number): Candidate {
  const symbol = `fake_${kind}_${number}`;
  const path = `src/fake-${kind}-${number}.ts`;
  return { key: findingKey("unused-export", path, symbol), type: "unused-export", path, symbol, detail: "a fake finding" };
}

/** A few made-up findings of every kind, for `npm run crew -- --fakes`. */
export function fakeWorld(): Pick<FakeWorld, "candidates" | "main" | "reports"> {
  const kinds = ["high", "medium", "low", "kept"] as const;
  const found = [1, 2].flatMap((number) => {
    return kinds.map((kind) => ({ candidate: fakeCandidate(kind, number), report: LOOKS[kind] }));
  });
  const reports = Object.fromEntries(found.map(({ candidate, report }) => [candidate.symbol, report]));
  return { candidates: found.map(({ candidate }) => candidate), main: FAKE_COMMIT, reports: { [FAKE_COMMIT]: reports } };
}
