// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { KEY, REPO, UNIT, fakeApi, openAt, report, shift, status } from "./helpers.tsx";

describe("the Morning Report", () => {
  it("shows only what holds something, with the next steps beside it and the night folded away", async () => {
    fakeApi({ "GET /api/status": status({ latestShift: shift() }), "GET /api/shifts/s1/report": report() });
    openAt("/report/s1");

    expect(await screen.findByRole("heading", { level: 1, name: /1 pull request is ready for review/ })).toBeTruthy();
    const titles = screen.getAllByRole("heading", { level: 2 }).map(({ textContent }) => textContent);
    expect(titles).toEqual(["Next steps", "Budget"]);
    expect(screen.getByText("How the night went")).toBeTruthy();
    expect(screen.getByText("1 pull request is ready for review on GitHub.")).toBeTruthy();
    expect(screen.getByText(/flagged 3 pieces of code that looked unused. A closer look showed 1 is in use, and 2 may really be unused./)).toBeTruthy();
    expect(screen.getByText("runs/s1/log.txt")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Morning Report" }).getAttribute("href")).toBe("/report/s1");
  });

  it("links each decision to its finding, and lists pull requests, interruptions, kept, failed and waiting work", async () => {
    fakeApi({
      "GET /api/status": status(),
      "GET /api/shifts/s1/report": report({
        fake: true,
        decisions: [{ unitKey: UNIT, repo: REPO, path: "src/a.ts", symbols: ["oldHelper"], confidence: "low", findingKeys: [KEY], reasons: ["A dynamic import may reach it."], patch: null }],
        pullRequests: [{ unitKey: UNIT, repo: REPO, path: "src/b.ts", symbols: ["b"], number: 53, url: "https://github.com/o/r/pull/53", state: "open", draft: false, gate: "failed" }],
        night: {
          ...report().night,
          interruptions: [{ cause: "killed", from: "2026-12-17T02:41:00.000Z", to: "2026-12-17T02:44:00.000Z", ms: 180_000, resumedAt: { step: "validate", repo: REPO } }],
          failedLooks: 2,
        },
        kept: [{ key: KEY, repo: REPO, path: "src/c.ts", symbol: "used", by: "evidence", reasons: ["Called from src/d.ts"] }],
        failures: [{ problem: "validation-failed", repo: REPO, path: "src/e.ts", symbols: ["flag"], reason: "A test broke." }],
        waiting: { units: [], fullRepos: [{ repo: REPO, open: 5, cap: 5 }], budget: ["model"], findings: 4, repos: [] },
      }),
    });
    openAt("/report/s1");

    expect(await screen.findByRole("heading", { level: 1, name: /^FAKE: / })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review oldHelper" }).getAttribute("href")).toBe(`/findings/${encodeURIComponent(REPO)}/${KEY}`);
    expect(screen.getByText(/open, SonarQube failed/)).toBeTruthy();
    expect(screen.getByText(/3 min 0 s: the crew was killed or crashed. It went on at validate./)).toBeTruthy();
    expect(screen.getByText(/2 looks at GitHub or SonarQube failed/)).toBeTruthy();
    expect(screen.getByText(/Called from src\/d.ts/)).toBeTruthy();
    expect(screen.getByText("Checks got worse")).toBeTruthy();
    expect(screen.getByText("A test broke.")).toBeTruthy();
    expect(screen.getByText(/The limit of 400 model calls was reached/)).toBeTruthy();
    expect(screen.getByText("4 findings not worked through yet.")).toBeTruthy();
    expect(screen.getByText("runs-fakes/s1/log.txt")).toBeTruthy();
  });

  it("puts what was stopped first, and leaves out sections with nothing in them", async () => {
    fakeApi({
      "GET /api/status": status(),
      "GET /api/shifts/s1/report": report({
        failures: [{ problem: "validation-failed", repo: REPO, path: "src/e.ts", symbols: ["flag"], reason: "A test broke." }],
      }),
    });
    openAt("/report/s1");
    expect(await screen.findByRole("heading", { level: 2, name: "Stopped for safety: 1" })).toBeTruthy();
    expect(document.getElementById("stopped")?.textContent).toContain("A test broke.");
    expect(screen.queryByRole("heading", { name: /Needs your decision/ })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Sections of the report" })).toBeNull();
  });

  it("shows the decisions of one repository when you choose it", async () => {
    const decision = (repo: string, symbol: string, unitKey: string) => ({
      unitKey,
      repo,
      path: `src/${symbol}.ts`,
      symbols: [symbol],
      confidence: "low" as const,
      findingKeys: [KEY],
      reasons: [],
      patch: null,
    });
    fakeApi({
      "GET /api/status": status(),
      "GET /api/shifts/s1/report": report({ decisions: [decision(REPO, "first", "aaaaaaaaaaa1"), decision("owner/other", "second", "aaaaaaaaaaa2"), decision("owner/other", "third", "aaaaaaaaaaa3")] }),
    });
    openAt("/report/s1");
    const repos = await screen.findByRole("group", { name: "Repository" });
    expect(within(repos).getByRole("button", { name: "All 3" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.setup().click(within(repos).getByRole("button", { name: "other 2" }));
    const section = document.getElementById("decisions") as HTMLElement;
    expect(within(section).queryByRole("link", { name: "Review first" })).toBeNull();
    expect(within(section).getByRole("link", { name: "Review second" })).toBeTruthy();
    expect(within(section).getByRole("link", { name: "Review third" })).toBeTruthy();
  });

  it("shows a shift that does not exist as an error", async () => {
    fakeApi({ "GET /api/status": status(), "GET /api/shifts/nope/report": () => ({ status: 404, body: { error: "There is no shift nope" } }) });
    openAt("/report/nope");
    expect((await screen.findByRole("alert")).textContent).toContain("There is no shift nope");
  });
});
