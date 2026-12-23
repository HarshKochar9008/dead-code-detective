import { type SetupCheck, count } from "@dcd/contracts/browser";
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api.ts";
import { KeysSetup } from "../settings-form.tsx";
import { SharingSetup } from "../sharing.tsx";
import { Button, Code, Icon, Notice, clockOf, shortRepo } from "../ui.tsx";

type Line = SetupCheck["items"][number];

/** "git: git version 2.47" reads as a name and what was found; a line without a short name is said whole. */
export function partsOf(text: string): { title: string; detail: string | undefined } {
  const at = text.indexOf(": ");
  if (at > 0 && at <= 100) return { title: text.slice(0, at), detail: text.slice(at + 2) };
  return { title: text, detail: undefined };
}

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

/** A line about a repository is named owner/name; every other line is about the system the crew runs on. */
export function isRepository(title: string): boolean {
  return REPOSITORY.test(title);
}

/** What went wrong, in words a person can act on. A link to an API's documentation helps nobody here. */
export function plainProblem(text: string): string {
  const missing = /reading the branch (\S+) of \S+ failed with status 404/.exec(text);
  if (missing) return `Not found on GitHub. The repository or its branch ${missing[1]} does not exist, or the token cannot see it.`;
  const link = text.indexOf(" - http");
  return (link === -1 ? text : text.slice(0, link)).trim();
}

function Mark({ ok }: Readonly<{ ok: boolean }>) {
  return (
    <span className={ok ? "text-success-ink" : "text-critical-ink"}>
      <Icon name={ok ? "check" : "alert"} />
      <span className="sr-only">{ok ? "OK" : "Problem"}</span>
    </span>
  );
}

function Problems({ lines }: Readonly<{ lines: Line[] }>) {
  return (
    <section aria-label="Needs fixing" className="flex flex-col gap-3">
      <h2>Needs fixing</h2>
      <ul className="card divide-y divide-line border-critical/40">
        {lines.map((line) => {
          const { title, detail } = partsOf(line.text);
          return (
            <li key={line.text} title={line.text} className="flex items-start gap-3 px-4 py-3">
              <span className="mt-0.5">
                <Mark ok={false} />
              </span>
              <div className="min-w-0">
                <p className="font-semibold [overflow-wrap:anywhere]">{title}</p>
                {detail && <p className="text-sm text-muted">{plainProblem(detail)}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-sm text-muted">
        A repository that is not found is skipped by the crew. Correct its name or branch in <Code>repos.json</Code>, or take it out.
      </p>
    </section>
  );
}

function System({ lines }: Readonly<{ lines: Line[] }>) {
  return (
    <section aria-label="System" className="flex flex-col gap-3">
      <h2>System</h2>
      <ul className="card divide-y divide-line">
        {lines.map((line) => {
          const { title, detail } = partsOf(line.text);
          return (
            <li key={line.text} className="flex items-start gap-3 px-4 py-3">
              <span className="mt-0.5">
                <Mark ok={line.ok} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{detail ? title : "SonarQube"}</p>
                <p className="text-sm text-muted [overflow-wrap:anywhere]">{detail ? plainProblem(detail) : title}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Repositories({ lines }: Readonly<{ lines: Line[] }>) {
  const ready = lines.filter(({ ok }) => ok).length;
  return (
    <section aria-label="Repositories" className="flex flex-col gap-3">
      <header className="flex items-baseline justify-between gap-4">
        <h2>Repositories</h2>
        <span className="text-sm text-muted">
          {ready} of {lines.length} ready
        </span>
      </header>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {lines.map((line) => {
          const { title, detail } = partsOf(line.text);
          const head = line.ok && detail ? detail.replace(" is at ", " · ") : null;
          return (
            <li
              key={line.text}
              title={line.text}
              className={`flex items-center gap-2 rounded-[6px] border px-3 py-2 ${line.ok ? "border-line bg-sheet" : "border-critical/40 bg-critical-soft"}`}
            >
              <Mark ok={line.ok} />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{shortRepo(title)}</span>
              {head && <span className="shrink-0 font-mono text-xs text-muted">{head}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Looks at everything the crew needs, as npm run crew -- --check does. It only reads, so it can be run at any time. */
export function SetupScreen() {
  const [check, setCheck] = useState<SetupCheck | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(true);
  const run = useCallback(() => {
    setBusy(true);
    setError(undefined);
    api.setup().then(
      (result) => {
        setCheck(result);
        setBusy(false);
      },
      (failure: unknown) => {
        setError(failure);
        setBusy(false);
      },
    );
  }, []);
  useEffect(run, [run]);
  const items = check?.items ?? [];
  const problems = items.filter(({ ok }) => !ok);
  const repos = items.filter(({ text }) => isRepository(partsOf(text).title));
  const system = items.filter((line) => !repos.includes(line));
  let headline = "Setup check";
  if (check) headline = problems.length > 0 ? `${count(problems.length, "problem")} to fix` : "Everything is ready";
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 aria-live="polite" className="text-title font-extrabold tracking-[-0.025em]">
            {headline}
          </h1>
          <p className="text-muted">
            {check
              ? `${items.length - problems.length} of ${items.length} checks passed · checked at ${clockOf(check.checkedAt, true)}`
              : "Looks at everything the crew needs. It only reads, and changes nothing."}
          </p>
        </div>
        <Button primary onClick={run} disabled={busy}>
          <Icon name="refresh" className={busy ? "animate-spin motion-reduce:animate-none" : ""} />
          {busy ? "Checking…" : "Check again"}
        </Button>
      </header>
      {error !== undefined && (
        <Notice tone="critical" role="alert">
          Could not run the check. {errorText(error)}
        </Notice>
      )}
      {check === undefined && error === undefined && (
        <p role="status" className="text-muted">
          Checking git, Tirion, GitHub and every listed repository, one after another. With many repositories this takes about a minute…
        </p>
      )}
      {problems.length > 0 && <Problems lines={problems} />}
      <KeysSetup onSaved={run} />
      <div className="grid items-start gap-8 lg:grid-cols-2">
        {check && <System lines={system} />}
        <SharingSetup />
      </div>
      {repos.length > 0 && <Repositories lines={repos} />}
      <p className="text-sm text-muted">
        The same check runs in a terminal with <Code>npm run crew -- --check</Code>. Neither the model nor SonarQube is asked, so their keys
        are not tested.
      </p>
    </div>
  );
}
