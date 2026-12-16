import type { AuditDecision, Candidate, CheckResult, Patch, Ref, ValidationReport } from "@dcd/contracts";
import type { Unit } from "@dcd/integrations";
import { removedTests } from "./diff.ts";
import type { Evidence } from "./evidence.ts";

/** GitHub refuses a body of more than 65536 characters. The rest is left for headings and the table. */
const MAX_FENCED = 40_000;
const MAX_FINDINGS = 100;
const MAX_REFS = 10;

export interface PrBodyInput {
  unit: Unit;
  evidence: Evidence[];
  patch: Patch;
  validation: ValidationReport;
  audit: AuditDecision;
}

/** Wraps text in a code fence that is longer than any run of backticks in it, so the text cannot end it. */
function fenced(text: string, limit: number): string {
  const clipped = text.length > limit ? `${text.slice(0, limit)}...` : text;
  const longest = Math.max(2, ...(clipped.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${clipped}\n${fence}`;
}

function refLines(title: string, refs: Ref[]): string[] {
  if (refs.length === 0) return [`${title}: none`];
  const shown = refs.slice(0, MAX_REFS).map(({ path, line, text }) => `  ${path}:${line} ${text.trim()}`);
  const more = refs.length > MAX_REFS ? [`  and ${refs.length - MAX_REFS} more`] : [];
  return [`${title}:`, ...shown, ...more];
}

function evidenceLines({ report, opinion, verdict }: Evidence): string[] {
  return [
    `Verdict: ${verdict.reasons.join("; ")}`,
    ...refLines("References found by the compiler", report.compilerRefs),
    ...refLines("Text matches", report.textMatches),
    ...refLines("Unresolved", report.unresolved),
    ...(report.testOnly ? ["Used only by its own tests"] : []),
    ...(opinion ? [`Investigator: ${opinion.summary}`] : []),
    ...(opinion?.objections ?? []).map((each) => `Objection: ${each}`),
  ];
}

function findingText({ symbol, path, line, detail }: Candidate, evidence: Evidence | undefined): string {
  const place = line === undefined ? path : `${path}:${line}`;
  return [`${symbol} in ${place}`, detail, ...(evidence ? evidenceLines(evidence) : [])].join("\n");
}

function checkCell(check: CheckResult | undefined): string {
  if (!check) return "not run";
  return check.tests === undefined ? check.status : `${check.status} (${check.tests} tests)`;
}

function checkTable({ baseline, after }: ValidationReport): string {
  const names = new Set([...baseline, ...after].map(({ name }) => name));
  const cell = (checks: CheckResult[], name: string) => checkCell(checks.find((check) => check.name === name));
  const rows = [...names].map((name) => `| ${name} | ${cell(baseline, name)} | ${cell(after, name)} |`);
  return ["| Check | Before | After |", "|---|---|---|", ...rows].join("\n");
}

/** All text from the repository or a model is inside a code fence, where Markdown and mentions do nothing. */
export function prBody({ unit, evidence, patch, validation, audit }: PrBodyInput): string {
  const findings = unit.findings.slice(0, MAX_FINDINGS);
  const left = unit.findings.length - findings.length;
  const tests = removedTests(patch.diff);
  const limit = Math.floor(MAX_FENCED / (findings.length + 2));
  const sections = [
    "Removes code that nothing appears to use. Made by an automated crew; it needs human review before it is merged.",
    "## Findings",
    ...findings.flatMap((finding, i) => [
      `${i + 1}. ${finding.type}, ${unit.confidence} confidence`,
      fenced(
        findingText(finding, evidence.find(({ verdict }) => verdict.key === finding.key)),
        limit,
      ),
    ]),
    ...(left > 0 ? [`And ${left} more.`] : []),
    "## Checks",
    checkTable(validation),
    "## Audit",
    fenced(audit.reasons.join("\n") || "Approved, with no reasons given.", limit),
    ...(tests.length > 0 ? ["## Removed tests", fenced(tests.join("\n"), limit)] : []),
  ];
  return `${sections.join("\n\n")}\n`;
}
