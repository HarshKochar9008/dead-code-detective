import type { ActivityEvent, FindingDetail, FindingRow, Report, Shift, Status, UnitRow } from "@dcd/contracts/browser";
import { cleanup, render } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { App } from "../src/App.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

export const T = "2026-12-17T02:44:03.000Z";
export const KEY = "0123456789ab";
export const UNIT = "ba9876543210";
export const COMMIT = "a".repeat(40);
export const REPO = "owner/harbour-ui";

export function shift(over: Partial<Shift> = {}): Shift {
  return { id: "s1", repos: [REPO], startedAt: "2026-12-16T23:00:00.000Z", endsAt: "2026-12-17T06:00:00.000Z", endedAt: null, ...over };
}

export function status(over: Partial<Status> = {}): Status {
  return {
    crew: "up",
    lastHeartbeat: T,
    fake: false,
    shift: null,
    latestShift: null,
    step: null,
    waitingCommands: [],
    counts: { findings: 37, investigated: 21, dead: 9, kept: 12, needDecision: 0, openPrs: 4, readyPrs: 3 },
    use: { model: { used: 91, cap: 400 }, tirion: { used: 4, cap: 40 } },
    lastEvent: 0,
    ...over,
  };
}

export function event(over: Partial<ActivityEvent> = {}): ActivityEvent {
  return { id: "e1", ts: T, shiftId: "s1", agent: "test-engineer", kind: "step.started", message: "Started validation", ...over };
}

export function finding(over: Partial<FindingRow> = {}): FindingRow {
  return {
    key: KEY,
    type: "unused-export",
    path: "src/lib/dates.ts",
    symbol: "formatLegacyDate",
    line: 45,
    detail: "No application code calls this function.",
    repo: REPO,
    commit: COMMIT,
    codeHash: "h",
    status: "dead",
    confidence: "medium",
    reasons: ["Only its own test uses it"],
    unitKey: UNIT,
    updatedAt: T,
    ...over,
  };
}

export function unit(over: Partial<UnitRow> = {}): UnitRow {
  return {
    key: UNIT,
    repo: REPO,
    commit: COMMIT,
    path: "src/lib/dates.ts",
    confidence: "medium",
    findingKeys: [KEY],
    state: "parked-approval",
    updatedAt: T,
    ...over,
  };
}

export function detail(over: Partial<FindingDetail> = {}): FindingDetail {
  return { finding: finding(), unit: unit(), decision: null, needsDecision: true, pr: null, history: [], ...over };
}

export function report(over: Partial<Report> = {}): Report {
  return {
    shiftId: "s1",
    fake: false,
    generatedAt: T,
    repos: [{ repo: REPO, commits: [COMMIT] }],
    counts: { found: 3, kept: 1, dead: 2, replaced: 0, readyPrs: 1 },
    decisions: [],
    pullRequests: [],
    night: {
      startedAt: "2026-12-16T23:00:00.000Z",
      endsAt: "2026-12-17T06:00:00.000Z",
      endedAt: "2026-12-17T06:00:00.000Z",
      until: "2026-12-17T06:00:00.000Z",
      runningMs: 25_000_000,
      busyMs: 20_000_000,
      idleMs: 5_000_000,
      downMs: 0,
      longestStretchMs: 25_000_000,
      interruptions: [],
      patches: { tested: 2, passed: 1, failed: 1 },
      use: { model: { used: 164, cap: 400 }, tirion: { used: 3, cap: 40 } },
      failedLooks: 0,
    },
    kept: [],
    failures: [],
    waiting: { units: [], fullRepos: [], budget: [], findings: 0, repos: [] },
    ...over,
  };
}

interface Answer {
  status?: number;
  body: unknown;
}
/** A body to answer with, or a function that gives the answer. */
type Route = object;

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

const json = (code: number, body: unknown) =>
  new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });

/**
 * Answers the page's requests from a table of "GET /api/status" to a body, or to a function of the request's body. A route
 * with a query is matched first, then the path alone. Anything else is a 404.
 */
export function fakeApi(routes: Record<string, Route>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = String(input);
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    const route = routes[`${method} ${path}`] ?? routes[`${method} ${path.split("?")[0]}`];
    if (route === undefined) return json(404, { error: `Nothing at ${method} ${path}` });
    if (typeof route !== "function") return json(200, route);
    const answer = await (route as (body: unknown) => Answer | Promise<Answer>)(body);
    return json(answer.status ?? 200, answer.body);
  });
  return calls;
}

/** The whole dashboard, opened at an address. */
export function openAt(path: string) {
  history.replaceState(null, "", path);
  return render(<App />);
}

/** A promise and the function that settles it, to hold an answer back while a test looks at the page. */
export function held<Value>(): { promise: Promise<Value>; release: (value: Value) => void } {
  let release: (value: Value) => void = () => undefined;
  const promise = new Promise<Value>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
