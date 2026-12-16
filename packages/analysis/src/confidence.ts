import { type Candidate, Confidence, type Opinion, type Ref, type ReferenceReport, type Verdict } from "@dcd/contracts";
import { MAX_REFS } from "./text-search.ts";

interface Rule {
  applies: boolean;
  reason: string;
}

interface Limit extends Rule {
  confidence: Confidence;
}

const SHOWN_PLACES = 3;

/** Kinds of findings whose users may be outside the repository. */
const USED_FROM_OUTSIDE: Partial<Record<Candidate["type"], string>> = {
  "unused-env": "An environment variable",
  "unreachable-route": "A route",
  "abandoned-flag": "A feature flag",
};

function places(refs: Ref[]): string {
  const shown = refs.slice(0, SHOWN_PLACES).map(({ path, line }) => `${path}:${line}`);
  const rest = refs.length - shown.length;
  if (rest === 0) return shown.join(", ");
  const count = refs.length >= MAX_REFS ? `at least ${rest}` : rest;
  return `${shown.join(", ")} and ${count} more ${rest === 1 ? "place" : "places"}`;
}

function lower(a: Confidence, b: Confidence): Confidence {
  const order = Confidence.options;
  return order.indexOf(a) > order.indexOf(b) ? a : b;
}

function reasonsFor(rules: Rule[]): string[] {
  return rules.filter(({ applies }) => applies).map(({ reason }) => reason);
}

function keepRules({ compilerRefs, testOnly, entryPoint }: ReferenceReport): Rule[] {
  return [
    { applies: compilerRefs.length > 0 && !testOnly, reason: `It is used in ${places(compilerRefs)}` },
    {
      applies: entryPoint,
      reason: "It is an entry point, so code outside this repository or a framework may use it",
    },
  ];
}

/** What limits the confidence, the most serious first. */
function limits(report: ReferenceReport, type: Candidate["type"], opinion: Opinion | null, hasTests: boolean): Limit[] {
  const { compilerRefs, textMatches, unresolved, dynamicReach, testOnly } = report;
  const named = unresolved.filter((ref) => isIn(textMatches, ref));
  const unnamed = unresolved.filter((ref) => !isIn(textMatches, ref));
  const outside = USED_FROM_OUTSIDE[type];
  return [
    { confidence: "low", applies: named.length > 0, reason: `Its name appears as text in ${places(named)}` },
    {
      confidence: "low",
      applies: unnamed.length > 0,
      reason: `It may be used without its name appearing, see ${places(unnamed)}`,
    },
    {
      confidence: "low",
      applies: dynamicReach,
      reason: "Code that picks modules or exports while running could reach it",
    },
    { confidence: "low", applies: opinion === null, reason: "The investigator gave no usable opinion" },
    { confidence: "medium", applies: testOnly, reason: `Only tests use it, in ${places(compilerRefs)}` },
    {
      confidence: "medium",
      applies: !hasTests,
      reason: "The repository has no passing tests that would notice a mistake",
    },
    {
      confidence: "medium",
      applies: outside !== undefined,
      reason: `${outside} may be used from outside this repository`,
    },
  ];
}

function isIn(refs: Ref[], { path, line }: Ref): boolean {
  return refs.some((ref) => ref.path === path && ref.line === line);
}

/** What the investigator's opinion does. It can only lower the confidence. */
function opinionLimits(opinion: Opinion | null, current: Confidence): Limit[] {
  const cap = opinion?.cap ?? "high";
  const objections = opinion?.objections ?? [];
  return [
    {
      confidence: cap,
      applies: lower(cap, current) !== current,
      reason: `The investigator limited the confidence to ${cap}`,
    },
    ...objections.map((objection): Limit => ({
      confidence: "medium",
      applies: true,
      reason: `The investigator objects: ${objection}`,
    })),
  ];
}

function lowest(rules: Limit[]): Confidence {
  return rules.filter(({ applies }) => applies).reduce<Confidence>((all, { confidence }) => lower(all, confidence), "high");
}

/** Facts that say something about the finding but change nothing. */
function observations({ compilerRefs, textMatches, unresolved }: ReferenceReport): Rule[] {
  const prose = textMatches.filter((ref) => !isIn(unresolved, ref));
  return [
    { applies: compilerRefs.length === 0, reason: "No references found by the TypeScript compiler" },
    {
      applies: prose.length > 0,
      reason: `Comments, documentation or test titles mention it, in ${places(prose)}, which is not a use`,
    },
  ];
}

/** Turns evidence into a verdict by fixed rules. The reasons name every rule that applied. */
export function score(
  report: ReferenceReport,
  candidate: Candidate,
  opinion: Opinion | null,
  { hasTests }: { hasTests: boolean },
): Verdict {
  const { key } = candidate;
  const kept = reasonsFor(keepRules(report));
  if (kept.length > 0) return { key, status: "kept", confidence: null, reasons: kept };
  const evidence = limits(report, candidate.type, opinion, hasTests);
  const judged = opinionLimits(opinion, lowest(evidence));
  return {
    key,
    status: "dead",
    confidence: lowest([...evidence, ...judged]),
    reasons: reasonsFor([...observations(report), ...evidence, ...judged]),
  };
}
