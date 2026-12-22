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
import { AGENT_NAMES, Badge, Button, Code, ConfidenceMark, Facts, Fold, Loaded, PrLink, Section, Time, Verdict, momentOf, plain, readable, sentence, shortRepo } from "../ui.tsx";

const TYPE_WORDS: Record<FindingType, string> = {
  "unused-file": "Unused file",
  "unused-export": "Unused export",
  "unused-dependency": "Unused dependency",
  "unused-env": "Unused environment variable",
  "unreachable-route": "Unreachable route",
  "abandoned-flag": "Abandoned feature flag",
};

/** Where a change stands, in words. */
const STATE_WORDS: Record<UnitRow["state"], string> = {
  queued: "Waiting its turn",
  working: "Being worked on",
  "parked-approval": "Waiting for your decision",
  "parked-blocked": "Blocked",
  done: "Done",
};

const OUTCOME_WORDS: Record<NonNullable<UnitRow["outcome"]>, string> = {
  "pr-opened": "a pull request was opened",
  kept: "the code was kept",
  rejected: "you kept the code",
  "validation-failed": "the checks got worse",
  "audit-refused": "the Auditor refused it",
  "patch-refused": "the patch was not accepted",
  blocked: "it was blocked",
  error: "something went wrong",
};

const DECISION_WORDS: Record<Decision, string> = { approved: "approved", rejected: "kept" };
const DECIDED: Record<Decision, string> = { approved: "Approved", rejected: "Kept" };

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
    <section
      aria-label="Your decision"
      className={`panel mt-8 flex flex-wrap items-center gap-x-6 gap-y-4 px-5 py-4 sm:px-6 ${detail.needsDecision ? "sticky top-3 z-10 shadow-raised" : ""}`}
    >
      <div className="min-w-0 grow basis-80">
        <p className="font-semibold">{detail.needsDecision ? "Remove this code?" : "Your decision"}</p>
        <p className="text-sm text-muted">{checks} Approving lets the crew open a draft pull request. Nothing is merged.</p>
        <p aria-live="polite" className={`mt-1 text-sm font-medium ${outcome?.ok === false ? "text-critical-ink" : "text-success-ink"}`}>
          {outcome && (outcome.ok ? outcome.text : `Not stored: ${outcome.text}`)}
        </p>
      </div>
      {detail.needsDecision && (
        <div className="flex flex-wrap gap-3">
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

/** How many references show before the rest fold away. */
const SHOWN_REFS = 3;
const isInstalled = ({ path }: Ref) => path.split("/").includes("node_modules");

function RefList({ refs }: Readonly<{ refs: Ref[] }>) {
  return (
    <ul className="space-y-1.5">
      {refs.map((ref) => (
        <li key={`${ref.path}:${ref.line}:${ref.text}`} className="min-w-0">
          <span className="block [overflow-wrap:anywhere]">
            <Code>
              {ref.path}:{ref.line}
            </Code>
          </span>
          <span className="caption block truncate font-mono" title={ref.text}>
            {ref.text.trim()}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Folded({ summary, children }: Readonly<{ summary: string; children: ReactNode }>) {
  return (
    <Fold summary={summary} className="mt-1">
      {children}
    </Fold>
  );
}

/** The repository's own files first. Matches inside installed packages say little about its code, so they fold away. */
function Refs({ refs, none }: Readonly<{ refs: Ref[]; none: string }>) {
  if (refs.length === 0) return <>{none}</>;
  const own = refs.filter((ref) => !isInstalled(ref));
  const installed = refs.filter(isInstalled);
  return (
    <>
      {own.length === 0 ? <p className="caption">None in the repository's own files</p> : <RefList refs={own.slice(0, SHOWN_REFS)} />}
      {own.length > SHOWN_REFS && (
        <Folded summary={`Show ${own.length - SHOWN_REFS} more`}>
          <RefList refs={own.slice(SHOWN_REFS)} />
        </Folded>
      )}
      {installed.length > 0 && (
        <Folded summary={`${installed.length} in installed packages`}>
          <RefList refs={installed} />
        </Folded>
      )}
    </>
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
      <p>{plain(opinion.summary)}</p>
      {opinion.objections.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">
          {[...new Set(opinion.objections)].map((objection) => (
            <li key={objection}>{plain(objection)}</li>
          ))}
        </ul>
      )}
      {opinion.cap && <p className="caption mt-2">It lowered the confidence to at most {opinion.cap}.</p>}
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
          <tr className="caption border-b border-line">
            <th className="py-2 font-normal">Check</th>
            <th className="font-normal">Before</th>
            <th className="font-normal">After</th>
          </tr>
        </thead>
        <tbody>
          {names.map((name) => (
            <tr key={name} className="border-b border-line text-sm">
              <th className="py-2 font-normal capitalize">{name}</th>
              <td>{checkText(find(validation.baseline, name))}</td>
              <td>{checkText(find(validation.after, name))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-sm">
        <Badge tone={validation.ok ? "success" : "critical"} dot>
          {checksText(validation.ok)}
        </Badge>
      </p>
    </>
  );
}

function lineLook(line: string): string {
  if (line.startsWith("+") && !line.startsWith("+++")) return "border-success bg-added";
  if (line.startsWith("-") && !line.startsWith("---")) return "border-critical bg-removed";
  return "border-transparent";
}

/** A diff's lines have no other identity than their place. */
function numbered(diff: string): { place: number; text: string }[] {
  return diff.split("\n").map((text, place) => ({ place, text }));
}

/** The diff as text. The + and - at the start of a line say what changed; the colour only repeats it. */
function Diff({ diff }: Readonly<{ diff: string }>) {
  return (
    <pre className="max-h-[32rem] overflow-auto rounded-lg bg-soft py-3 font-mono text-[13px] leading-6">
      {numbered(diff).map(({ place, text }) => (
        <span key={place} className={`block border-l-4 px-4 ${lineLook(text)}`}>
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
          <p className="mb-2 text-sm text-muted">
            {count(patch.removed, "line")} removed, {patch.added} added, in {count(patch.files.length, "file")}. Branch{" "}
            <Code>{patch.branch}</Code>.
          </p>
          <Diff diff={patch.diff} />
        </>
      ) : (
        <p>There is no patch yet.</p>
      )}
      <h3 className="mt-6 mb-1">Auditor</h3>
      {audit ? (
        <p>
          {audit.approved ? "Approved" : "Refused"}. {audit.reasons.map(plain).join(" ")}
        </p>
      ) : (
        <p>Not audited yet.</p>
      )}
    </>
  );
}

const LATEST = 3;

function EventList({ events }: Readonly<{ events: FindingDetail["history"] }>) {
  return (
    <ol className="border-t border-line">
      {events.map((event) => (
        <li key={event.id} className="border-b border-line py-3 text-sm">
          <span className="caption flex gap-2">
            <Time iso={event.ts} withSeconds />
            <span>·</span>
            <span>{AGENT_NAMES[event.agent]}</span>
          </span>
          <span className="mt-0.5 line-clamp-3 [overflow-wrap:anywhere]" title={event.message}>
            {readable(event.message)}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The newest few events, and the rest folded away: a finding can have dozens. */
function History({ events }: Readonly<{ events: FindingDetail["history"] }>) {
  if (events.length === 0) return <p>No events yet.</p>;
  const newest = events.toReversed();
  const rest = newest.slice(LATEST);
  return (
    <>
      <EventList events={newest.slice(0, LATEST)} />
      {rest.length > 0 && (
        <Fold summary={`Show ${rest.length} earlier`} className="mt-2">
          <EventList events={rest} />
        </Fold>
      )}
    </>
  );
}

function Standing({ detail }: Readonly<{ detail: FindingDetail }>) {
  const { unit, decision, pr } = detail;
  if (!unit) return <p>This finding has no change yet.</p>;
  const rows: [string, ReactNode][] = [
    ["State", unit.outcome ? `${STATE_WORDS[unit.state]}: ${OUTCOME_WORDS[unit.outcome]}` : STATE_WORDS[unit.state]],
    ["Reason", unit.reason ? sentence(plain(unit.reason)) : "None stored"],
    ["Your decision", decision ? `${DECIDED[decision.decision]} on ${momentOf(decision.decidedAt)}` : "None"],
    ["Pull request", pr ? <PrLink key="pr" number={pr.number} url={pr.url} /> : "None"],
  ];
  if (pr) rows.push(["Its state", prState(pr)]);
  return <Facts rows={rows} />;
}

function Body({ detail, reload }: Readonly<{ detail: FindingDetail; reload: () => void }>) {
  const { finding, unit, history } = detail;
  const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
  return (
    <>
      <h1 className="font-mono font-medium tracking-tight">{finding.symbol}</h1>
      <p className="caption mt-1 [overflow-wrap:anywhere]" title={finding.repo}>
        <span className="font-mono">{where}</span> · {shortRepo(finding.repo)}
      </p>
      <p className="mt-4 flex flex-wrap items-center gap-2">
        <Verdict status={finding.status} />
        <ConfidenceMark confidence={finding.confidence} />
        <Badge>{TYPE_WORDS[finding.type]}</Badge>
      </p>
      {(detail.needsDecision || detail.decision) && <DecisionPanel detail={detail} onDecided={reload} />}
      <div className="mt-12 grid items-start gap-x-12 gap-y-12 lg:grid-cols-2">
        <div className="space-y-12">
          <Section title="Why it was flagged">
            <p>{sentence(plain(finding.detail))}</p>
            {finding.reasons.length > 0 && (
              <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted [overflow-wrap:anywhere]">
                {[...new Set(finding.reasons)].map((reason) => (
                  <li key={reason}>{sentence(plain(reason))}</li>
                ))}
              </ul>
            )}
          </Section>
          <Section title="The Investigator's opinion">
            <Opinion finding={finding} />
          </Section>
          <Section title="Evidence">
            <Evidence finding={finding} report={finding.report} />
          </Section>
        </div>
        <div className="space-y-12">
          <Section title="Where it stands">
            <Standing detail={detail} />
          </Section>
          {unit && (
            <>
              <Section title="Proposed change">
                <Change unit={unit} />
              </Section>
              <Section title="Validation">
                <Checks unit={unit} />
              </Section>
            </>
          )}
          <Section title="History" count={history.length}>
            <History events={history} />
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
