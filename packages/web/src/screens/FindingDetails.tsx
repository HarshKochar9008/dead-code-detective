import {
  type CheckResult,
  type Decision,
  type FindingDetail,
  type FindingRow,
  type FindingType,
  type Ref,
  type ReferenceReport,
  type UnitRow,
  checksText,
  count,
  prState,
} from "@dcd/contracts/browser";
import { type ReactNode, useCallback } from "react";
import { useAction } from "../action.ts";
import { ApiFailure, api, errorText } from "../api.ts";
import { useResource } from "../live.tsx";
import { AGENT_NAMES, Button, Code, ConfidenceMark, Facts, Link, Loaded, PrLink, Section, Time, momentOf } from "../ui.tsx";

const TYPE_WORDS: Record<FindingType, string> = {
  "unused-file": "Unused file",
  "unused-export": "Unused export",
  "unused-dependency": "Unused dependency",
  "unused-env": "Unused environment variable",
  "unreachable-route": "Unreachable route",
  "abandoned-flag": "Abandoned feature flag",
};

const STATUS_WORDS: Record<FindingRow["status"], string> = {
  kept: "Kept: it is in use",
  dead: "May be dead",
  candidate: "No verdict yet",
};

const DECISION_WORDS: Record<Decision, string> = { approved: "approved", rejected: "kept" };

/** A second decision is refused. The page then says which one counts. */
function decisionError(error: unknown): string {
  if (error instanceof ApiFailure && error.status === 409 && error.body?.current) {
    return `Someone decided first: the change was ${DECISION_WORDS[error.body.current]}, and that decision counts.`;
  }
  return errorText(error);
}

function DecisionPanel({ detail, onDecided }: Readonly<{ detail: FindingDetail; onDecided: () => void }>) {
  const { busy, outcome, run } = useAction(decisionError);
  const unit = detail.unit;
  if (!unit) return null;
  const decide = (decision: Decision) => void run(() => api.decide(unit.key, decision), onDecided);
  const checks = unit.patch ? checksText(unit.validation?.ok ?? null) : "There is no patch yet. The crew makes one after you approve.";
  return (
    <section aria-label="Your decision" className="mt-8 flex flex-wrap items-center gap-6 border-y border-accent bg-tint px-6 py-5">
      <div className="grow">
        <p className="font-semibold">Remove this code?</p>
        <p>{checks} Approving lets the crew open a draft pull request. Nothing is merged.</p>
        <p aria-live="polite" className={outcome?.ok === false ? "text-accent" : ""}>
          {outcome && (outcome.ok ? outcome.text : `Not stored: ${outcome.text}`)}
        </p>
      </div>
      {detail.needsDecision && (
        <div className="flex gap-3">
          <Button onClick={() => decide("rejected")} disabled={busy}>
            Keep this code
          </Button>
          <Button primary onClick={() => decide("approved")} disabled={busy}>
            Approve removal
          </Button>
        </div>
      )}
    </section>
  );
}

function Refs({ refs, none }: Readonly<{ refs: Ref[]; none: string }>) {
  if (refs.length === 0) return <>{none}</>;
  return (
    <ul>
      {refs.map((ref) => (
        <li key={`${ref.path}:${ref.line}:${ref.text}`}>
          <Code>
            {ref.path}:{ref.line}
          </Code>{" "}
          <span className="font-mono text-sm text-muted">{ref.text}</span>
        </li>
      ))}
    </ul>
  );
}

const yesNo = (value: boolean, yes: string, no: string) => (value ? yes : no);

function Evidence({ finding, report }: Readonly<{ finding: FindingRow; report: ReferenceReport | undefined }>) {
  const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
  const place: [string, ReactNode] = ["Where", <Code key="where">{where}</Code>];
  if (!report) return <Facts rows={[place, ["References", "Not traced yet"]]} />;
  return (
    <Facts
      rows={[
        place,
        ["Compiler references", <Refs key="c" refs={report.compilerRefs} none="None" />],
        ["Text matches", <Refs key="t" refs={report.textMatches} none="None elsewhere" />],
        ["Unresolved", <Refs key="u" refs={report.unresolved} none="None" />],
        ["Passed on by", <Refs key="r" refs={report.reexports ?? []} none="Nothing" />],
        ["Only tests use it", yesNo(report.testOnly, "Yes", "No")],
        ["Dynamic imports", yesNo(report.dynamicReach, "One may reach it", "None can reach it")],
        ["Public entry point", yesNo(report.entryPoint, "Yes", "No")],
      ]}
    />
  );
}

function Opinion({ finding }: Readonly<{ finding: FindingRow }>) {
  const { opinion } = finding;
  if (!opinion) return <p>The Investigator has not given an opinion.</p>;
  return (
    <>
      <p>{opinion.summary}</p>
      {opinion.objections.length > 0 && (
        <ul className="mt-2 list-disc pl-5">
          {opinion.objections.map((objection) => (
            <li key={objection}>{objection}</li>
          ))}
        </ul>
      )}
      {opinion.cap && <p className="mt-2">It lowered the confidence to at most {opinion.cap}.</p>}
    </>
  );
}

function checkText(check: CheckResult | undefined): string {
  if (!check) return "Not run";
  const words = { pass: "Pass", fail: "Fail", "not-available": "Not available" }[check.status];
  return check.tests === undefined ? words : `${words}, ${count(check.tests, "test")}`;
}

function Checks({ unit }: Readonly<{ unit: UnitRow }>) {
  const { validation } = unit;
  if (!validation) return <p>Not checked yet.</p>;
  const names = [...new Set([...validation.baseline, ...validation.after].map(({ name }) => name))];
  const find = (list: CheckResult[], name: string) => list.find((check) => check.name === name);
  return (
    <>
      <table className="w-full text-left">
        <thead>
          <tr className="border-b border-ink text-sm text-muted">
            <th className="py-2">Check</th>
            <th>Before</th>
            <th>After</th>
          </tr>
        </thead>
        <tbody>
          {names.map((name) => (
            <tr key={name} className="border-b border-line">
              <th className="py-2 font-normal capitalize">{name}</th>
              <td>{checkText(find(validation.baseline, name))}</td>
              <td>{checkText(find(validation.after, name))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2">{checksText(validation.ok)}</p>
    </>
  );
}

function lineLook(line: string): string {
  if (line.startsWith("+") && !line.startsWith("+++")) return "bg-added";
  if (line.startsWith("-") && !line.startsWith("---")) return "bg-tint";
  return "";
}

/** A diff's lines have no other identity than their place. */
function numbered(diff: string): { place: number; text: string }[] {
  return diff.split("\n").map((text, place) => ({ place, text }));
}

/** The diff as text. The + and - at the start of a line say what changed; the colour only repeats it. */
function Diff({ diff }: Readonly<{ diff: string }>) {
  return (
    <pre className="overflow-x-auto rounded-sm border border-line bg-sheet py-3 font-mono text-sm">
      {numbered(diff).map(({ place, text }) => (
        <span key={place} className={`block px-4 ${lineLook(text)}`}>
          {text || " "}
        </span>
      ))}
    </pre>
  );
}

function Change({ unit }: Readonly<{ unit: UnitRow }>) {
  const { patch, audit } = unit;
  return (
    <>
      {patch ? (
        <>
          <p className="mb-2 text-muted">
            {count(patch.removed, "line")} removed, {patch.added} added, in {count(patch.files.length, "file")}. Branch{" "}
            <Code>{patch.branch}</Code>.
          </p>
          <Diff diff={patch.diff} />
        </>
      ) : (
        <p>There is no patch yet.</p>
      )}
      <h3 className="mt-6">Auditor</h3>
      {audit ? (
        <p>
          {audit.approved ? "Approved" : "Refused"}. {audit.reasons.join(" ")}
        </p>
      ) : (
        <p>Not audited yet.</p>
      )}
    </>
  );
}

function Standing({ detail }: Readonly<{ detail: FindingDetail }>) {
  const { unit, decision, pr } = detail;
  if (!unit) return <p>This finding has no change yet.</p>;
  const rows: [string, ReactNode][] = [
    ["State", unit.outcome ? `${unit.state}, ${unit.outcome}` : unit.state],
    ["Reason", unit.reason ?? "None stored"],
    ["Your decision", decision ? `${DECISION_WORDS[decision.decision]} on ${momentOf(decision.decidedAt)}` : "None"],
    ["Pull request", pr ? <PrLink key="pr" number={pr.number} url={pr.url} /> : "None"],
  ];
  if (pr) rows.push(["SonarQube and state", prState(pr)]);
  return <Facts rows={rows} />;
}

function Body({ detail, reload }: Readonly<{ detail: FindingDetail; reload: () => void }>) {
  const { finding, unit, history } = detail;
  return (
    <>
      <p className="text-muted">
        <Link href="/">Command Centre</Link> / <span className="font-mono">{finding.repo}</span> / <span className="font-mono">{finding.path}</span>
      </p>
      <h1 className="mt-2 font-mono">{finding.symbol}</h1>
      <p className="mt-2 flex flex-wrap gap-6">
        <span>{TYPE_WORDS[finding.type]}</span>
        <ConfidenceMark confidence={finding.confidence} />
        <span>{STATUS_WORDS[finding.status]}</span>
      </p>
      {(detail.needsDecision || detail.decision) && <DecisionPanel detail={detail} onDecided={reload} />}
      <div className="grid gap-x-12 lg:grid-cols-2">
        <div>
          <Section title="Why it was flagged">
            <p>{finding.detail}</p>
            {finding.reasons.length > 0 && (
              <ul className="mt-2 list-disc pl-5">
                {finding.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </Section>
          <Section title="Evidence">
            <Evidence finding={finding} report={finding.report} />
          </Section>
          <Section title="The Investigator's opinion">
            <Opinion finding={finding} />
          </Section>
          <Section title="Where it stands">
            <Standing detail={detail} />
          </Section>
          {unit && (
            <Section title="Validation">
              <Checks unit={unit} />
            </Section>
          )}
        </div>
        <div>
          {unit && (
            <Section title="Proposed change">
              <Change unit={unit} />
            </Section>
          )}
          <Section title="History">
            {history.length === 0 ? (
              <p>No events yet.</p>
            ) : (
              <ol>
                {history.map((event) => (
                  <li key={event.id} className="border-b border-line py-2">
                    <Time iso={event.ts} withSeconds /> <span className="font-semibold">{AGENT_NAMES[event.agent]}</span> {event.message}
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

export function FindingDetails({ repo, findingKey }: Readonly<{ repo: string; findingKey: string }>) {
  const load = useCallback(() => api.finding(repo, findingKey), [repo, findingKey]);
  const detail = useResource(load, `finding-${repo}-${findingKey}`);
  return (
    <Loaded resource={detail} what="the finding">
      {(data) => <Body detail={data} reload={detail.reload} />}
    </Loaded>
  );
}
