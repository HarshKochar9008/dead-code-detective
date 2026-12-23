// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { REPO, event, fakeApi, held, openAt, shift, status } from "./helpers.tsx";

const repos = { items: [{ repo: REPO, branch: null, sonarProject: null, hold: null, head: null, survey: null, openPrs: 0 }] };
const noFindings = { items: [], total: 0, limit: 50, offset: 0 };
const noEvents = { items: [], next: 0, last: 0 };
const base = { "GET /api/repos": repos, "GET /api/findings": noFindings, "GET /api/events": noEvents };

function crewBanner(text: HTMLElement): HTMLElement {
  const banner = text.closest<HTMLElement>("[role=alert]");
  if (!banner) throw new Error("The crew's banner is not an alert");
  return banner;
}

describe("the Command Centre", () => {
  it("starts a shift with the chosen repositories and hours, and shows the answer", async () => {
    const answer = held<{ body: unknown }>();
    const calls = fakeApi({ ...base, "GET /api/status": status(), "POST /api/shift/start": () => answer.promise });
    openAt("/");
    const user = userEvent.setup();

    expect(await screen.findByRole("heading", { level: 1, name: /^The crew is resting\./ })).toBeTruthy();
    const hours = await screen.findByRole("spinbutton", { name: "Hours" });
    await user.clear(hours);
    await user.type(hours, "2.5");
    const start = screen.getByRole("button", { name: "Start a shift" });
    await user.click(start);

    expect(calls.filter(({ method }) => method === "POST")).toEqual([
      { method: "POST", path: "/api/shift/start", body: { repos: [REPO], hours: 2.5 } },
    ]);
    expect(start.hasAttribute("disabled")).toBe(true);
    answer.release({ body: { message: "The crew starts a shift when it next looks." } });
    expect(await screen.findByText("The crew starts a shift when it next looks.")).toBeTruthy();
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
  });

  it("cannot start without a repository", async () => {
    fakeApi({ ...base, "GET /api/status": status() });
    openAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: /harbour-ui/ }));
    expect(screen.getByRole("button", { name: "Start a shift" }).hasAttribute("disabled")).toBe(true);
  });

  it("says what is wrong when a start is refused", async () => {
    fakeApi({
      ...base,
      "GET /api/status": status(),
      "POST /api/shift/start": () => ({ status: 409, body: { error: "A shift is already under way" } }),
    });
    openAt("/");
    await userEvent.setup().click(await screen.findByRole("button", { name: "Start a shift" }));
    expect(await screen.findByText("Not done: A shift is already under way")).toBeTruthy();
  });

  it("stops the shift after the current step", async () => {
    const step = { name: "validate", agent: "test-engineer" as const, repo: REPO, ref: null, message: "validating a patch", startedAt: "2026-12-17T02:40:00.000Z" };
    const calls = fakeApi({
      ...base,
      "GET /api/status": status({ shift: shift(), latestShift: shift(), step }),
      "POST /api/shift/stop": { message: "The crew stops after this step." },
    });
    openAt("/");

    expect(await screen.findByRole("heading", { level: 1, name: "The crew is working." })).toBeTruthy();
    expect(screen.getByText(/Now Test Engineer: validating a patch/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Stop after this step" }));
    expect(await screen.findByText("The crew stops after this step.")).toBeTruthy();
    expect(calls).toContainEqual({ method: "POST", path: "/api/shift/stop", body: {} });
  });

  it("shows a stop that waits for the crew as asked for", async () => {
    fakeApi({ ...base, "GET /api/status": status({ shift: shift(), waitingCommands: ["stop"] }) });
    openAt("/");
    expect((await screen.findByRole("button", { name: "Stop asked for" })).hasAttribute("disabled")).toBe(true);
  });

  it("puts a banner with the restart command on every screen when the crew is down", async () => {
    fakeApi({ ...base, "GET /api/status": status({ crew: "down", shift: shift() }) });
    openAt("/report/s1");
    const banner = crewBanner(await screen.findByRole("heading", { level: 2, name: "The crew is down" }));
    expect(banner.textContent).toContain("Nothing is being worked on, and shift s1 waits for it");
    expect(within(banner).getByText("npm run crew")).toBeTruthy();
  });

  it("labels a run with fakes on every screen, and gives the restart command with fakes", async () => {
    fakeApi({ ...base, "GET /api/status": status({ crew: "down", fake: true }) });
    openAt("/findings/x/0123456789ab");
    expect(await screen.findByText(/^Fake data\./)).toBeTruthy();
    expect(within(crewBanner(screen.getByRole("heading", { level: 2, name: "The crew is down" }))).getByText("npm run crew -- --fakes")).toBeTruthy();
  });

  it("tells how to start a crew that never ran", async () => {
    fakeApi({ ...base, "GET /api/status": status({ crew: "never-started" }) });
    openAt("/");
    expect((await screen.findByText(/The crew has not run yet/)).closest("[role=status]")?.textContent).toContain("npm run crew");
  });

  it("lists recent events newest first and what waits for a decision", async () => {
    const waiting = {
      items: [
        {
          key: "0123456789ab",
          type: "unused-export",
          path: "src/a.ts",
          symbol: "oldHelper",
          repo: REPO,
          commit: "a".repeat(40),
          status: "dead",
          confidence: "low",
          reasons: [],
          updatedAt: "2026-12-17T02:00:00.000Z",
          detail: "unused",
          unit: null,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    };
    const calls = fakeApi({
      ...base,
      "GET /api/status": status({ lastEvent: 2, counts: { ...status().counts, needDecision: 1 } }),
      "GET /api/findings": waiting,
      "GET /api/events": {
        items: [
          { seq: 1, event: event({ id: "a", message: "First thing" }) },
          { seq: 2, event: event({ id: "b", message: "Second thing", agent: "system" }) },
        ],
        next: 2,
        last: 2,
      },
    });
    openAt("/");

    const second = await screen.findByText("Second thing");
    const first = screen.getByText("First thing");
    expect(second.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review oldHelper" }).getAttribute("href")).toBe("/findings/owner%2Fharbour-ui/0123456789ab");
    expect(calls.map(({ path }) => path)).toContain("/api/findings?needsDecision=true&limit=5");
  });

  it("switches between the decisions and all findings, with their verdict and pull request", async () => {
    const found = {
      items: [
        {
          key: "0123456789ab",
          type: "unused-export",
          path: "src/a.ts",
          symbol: "oldHelper",
          repo: REPO,
          commit: "a".repeat(40),
          status: "dead",
          confidence: "high",
          reasons: [],
          updatedAt: "2026-12-17T02:00:00.000Z",
          detail: "unused",
          unit: { state: "done", outcome: null, decision: null, needsDecision: false, pr: { number: 7, url: "https://github.com/o/r/pull/7", state: "open", draft: true, gate: "passed" } },
        },
        {
          key: "ba9876543210",
          type: "unused-file",
          path: "README",
          symbol: "README",
          repo: REPO,
          commit: "a".repeat(40),
          status: "kept",
          confidence: null,
          reasons: [],
          updatedAt: "2026-12-17T02:00:00.000Z",
          detail: "kept",
          unit: null,
        },
      ],
      total: 3,
      limit: 6,
      offset: 0,
    };
    const calls = fakeApi({ ...base, "GET /api/status": status(), "GET /api/findings": found });
    openAt("/");
    const user = userEvent.setup();

    // Nothing waits for a decision, so the findings show first.
    expect(await screen.findByRole("heading", { name: /^Investigation results/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Pending decisions/ }));
    expect(await screen.findByRole("heading", { name: /^Pending decisions/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^All findings/ }));
    expect(await screen.findByRole("heading", { name: /^Investigation results/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^All findings/ }).getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText("PR #7")).toBeTruthy();
    const kept = screen.getByRole("link", { name: "Details README" }).closest("li") as HTMLElement;
    expect(within(kept).getByText("In use")).toBeTruthy();
    expect(screen.getByText("No PR")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show 1 more" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Details oldHelper" }).getAttribute("href")).toBe("/findings/owner%2Fharbour-ui/0123456789ab");
    expect(calls.map(({ path }) => path)).toContain("/api/findings?limit=12");
  });

  it("puts what waits for you first, and the start of the next shift after it", async () => {
    fakeApi({ ...base, "GET /api/status": status({ counts: { ...status().counts, needDecision: 3 } }) });
    openAt("/");
    const waiting = await screen.findByRole("region", { name: "Waiting for you" });
    expect(waiting.textContent).toContain("3 changes are waiting for your decision");
    expect(within(waiting).getByRole("link", { name: "Start reviewing" }).getAttribute("href")).toBe("#work");
    const decisions = await screen.findByRole("heading", { name: /^Pending decisions/ });
    const start = await screen.findByRole("region", { name: "Start a shift" });
    expect(decisions.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts the start of a shift first when nothing waits for you", async () => {
    fakeApi({ ...base, "GET /api/status": status() });
    openAt("/");
    const start = await screen.findByRole("region", { name: "Start a shift" });
    const results = await screen.findByRole("heading", { name: /^Investigation results/ });
    expect(start.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("lists the repositories once, in the picker, with what each has to say", async () => {
    const survey = { repo: REPO, commit: "b".repeat(40), baseline: [], reportOnly: true, hasTests: false, candidates: 4, finishedAt: "2026-12-17T01:00:00.000Z" };
    fakeApi({ ...base, "GET /api/status": status(), "GET /api/repos": { items: [{ ...repos.items[0], head: { commit: "b".repeat(40), checkedAt: "2026-12-17T01:00:00.000Z" }, survey, openPrs: 2 }] } });
    openAt("/");
    // Phones show the note under the name, wider screens in a column of its own.
    expect(await screen.findAllByText("4 findings, 2 open PRs")).toHaveLength(2);
    expect(screen.getByText("A check fails")).toBeTruthy();
    expect(screen.getByText("main · bbbbbbb")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Repositories/ })).toBeNull();
  });

  it("dates the activity that is not from today", async () => {
    fakeApi({
      ...base,
      "GET /api/status": status({ lastEvent: 2 }),
      "GET /api/events": {
        items: [
          { seq: 1, event: event({ id: "a", ts: "2026-12-17T02:00:00.000Z", message: "Long ago" }) },
          { seq: 2, event: event({ id: "b", ts: new Date().toISOString(), message: "Just now" }) },
        ],
        next: 2,
        last: 2,
      },
    });
    openAt("/");
    const old = (await screen.findByText("Long ago")).closest("li") as HTMLElement;
    expect(within(old).getByText(/^(17 Dec|Dec 17)$/)).toBeTruthy();
    const today = screen.getByText("Just now").closest("li") as HTMLElement;
    expect(within(today).queryByText(/Dec/)).toBeNull();
  });

  it("filters all findings by verdict, shows which one is on, and goes back to all", async () => {
    const calls = fakeApi({ ...base, "GET /api/status": status() });
    openAt("/");
    const user = userEvent.setup();
    const verdicts = await screen.findByRole("group", { name: "Verdict" });
    await user.click(within(verdicts).getByRole("button", { name: "May be unused" }));
    await waitFor(() => expect(calls.map(({ path }) => path)).toContain("/api/findings?limit=12&status=dead"));
    expect(within(verdicts).getByRole("button", { name: "May be unused" }).getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText("No findings with this verdict yet.")).toBeTruthy();
    await user.click(within(verdicts).getByRole("button", { name: "All" }));
    await waitFor(() => expect(calls.at(-1)?.path).toBe("/api/findings?limit=12"));
  });

  it("says so when the API cannot be reached", async () => {
    fakeApi({});
    globalThis.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
    openAt("/");
    expect((await screen.findByRole("alert")).textContent).toContain("The API cannot be reached");
  });
});
