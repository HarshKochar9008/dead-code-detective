import type { Opinion, Verdict } from "@dcd/contracts";
import { afterAll, expect, it, vi } from "vitest";
import { findCandidates, score, traceReferences } from "../src/index.ts";
import { fixtureRepo, install, removeRepos } from "./helpers.ts";

vi.setConfig({ testTimeout: 60_000 });

afterAll(removeRepos);

const agrees: Opinion = { summary: "", objections: [], cap: null };

/** Every finding of a repository, under its confidence or "kept". */
async function verdicts(root: string): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {};
  for (const candidate of await findCandidates(root)) {
    const report = await traceReferences(root, candidate);
    const verdict: Verdict = score(report, candidate, agrees, { hasTests: true });
    const name = candidate.type === "unused-file" ? candidate.path : `${candidate.path} ${candidate.symbol}`;
    const group = verdict.confidence ?? "kept";
    found[group] = [...(found[group] ?? []), name];
  }
  return found;
}

it("rates only the dead look-alikes high", async () => {
  const root = fixtureRepo("look-alikes");
  install(root, { "dead-dependency": {}, "script-only-tool": {}, "used-dependency": {}, vitest: {} });
  expect(await verdicts(root)).toEqual({
    high: [
      "package.json dead-dependency",
      "src/barrel.ts deadThroughBarrel",
      "src/helpers.ts DeadType",
      "src/helpers.ts deadFn",
      "src/helpers.ts deadThroughBarrel",
      "src/helpers.ts namedInYamlComment",
      "src/helpers.ts onlyInComment",
      "src/helpers.ts onlyInProse",
      "src/helpers.ts separator",
      "src/widget.tsx DeadWidget",
      "src/orphan.ts",
    ],
    low: [
      "package.json script-only-tool",
      "package.json vitest",
      "src/helpers.ts namedInYaml",
      "src/actions.ts",
      "src/plugins/a.ts",
    ],
  });
});

it("keeps what another workspace uses", async () => {
  const root = fixtureRepo("monorepo");
  install(root, { "shared-dependency": {} });
  expect(await verdicts(root)).toEqual({
    high: ["packages/lib/package.json shared-dependency"],
    kept: ["packages/lib/src/internal.ts", "packages/lib/src/tools.ts"],
  });
});

it("keeps what is used through require", async () => {
  expect(await verdicts(fixtureRepo("commonjs"))).toEqual({
    high: ["lib/named.js deadNamed", "lib/object.js deadInObject"],
    kept: ["lib/named.js viaProperty"],
  });
});
