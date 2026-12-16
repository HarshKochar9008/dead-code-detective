import { type Candidate, type FindingType, findingKey } from "@dcd/contracts";
import { type KnipItem, type KnipOptions, type KnipReport, knipReport } from "./knip.ts";

type Issue = KnipReport["issues"][number];

function toCandidate(type: FindingType, path: string, { name, line }: KnipItem, detail: string): Candidate {
  return { key: findingKey(type, path, name), type, path, symbol: name, ...(line && { line }), detail };
}

function candidatesIn(issue: Issue): Candidate[] {
  const { file } = issue;
  return [
    ...issue.files.map((item) => toCandidate("unused-file", item.name, item, "No entry point leads to this file")),
    ...issue.exports.map((item) => toCandidate("unused-export", file, item, "No other file imports this export")),
    ...issue.types.map((item) => toCandidate("unused-export", file, item, "No other file imports this exported type")),
    ...issue.dependencies.map((item) => toCandidate("unused-dependency", file, item, "Listed in dependencies")),
    ...issue.devDependencies.map((item) => toCandidate("unused-dependency", file, item, "Listed in devDependencies")),
  ];
}

function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const sortText = ({ type, path, symbol }: Candidate) => `${type} ${path} ${symbol}`;

/**
 * The files, exports and dependencies that knip finds unused. They are only suspects: `traceReferences` looks for
 * what knip cannot see. Loading the target's config runs its code, in a child without our tokens.
 */
export async function findCandidates(root: string, options: KnipOptions = {}): Promise<Candidate[]> {
  const { issues } = await knipReport(root, options);
  const byKey = new Map(issues.flatMap(candidatesIn).map((candidate) => [candidate.key, candidate]));
  return [...byKey.values()].sort((a, b) => compare(sortText(a), sortText(b)));
}
