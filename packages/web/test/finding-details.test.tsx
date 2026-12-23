// @vitest-environment jsdom
import type { PrRow } from "@dcd/contracts/browser";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { COMMIT, KEY, REPO, UNIT, detail, fakeApi, finding, held, openAt, status, unit } from "./helpers.tsx";

const PATH = `/findings/${encodeURIComponent(REPO)}/${KEY}`;
const DETAIL = `GET /api/findings/${KEY}?repo=${encodeURIComponent(REPO)}`;
const DECIDE = `POST /api/units/${UNIT}/decision`;

function pr(url: string): PrRow {
  return { repo: REPO, number: 48, url, unitKey: UNIT, branch: "dead-code/x", state: "open", draft: true, gate: "passed", updatedAt: "2026-12-17T03:00:00.000Z" };
}

describe("Finding Details", () => {
  it("approves the change, shows the answer and loads the finding again", async () => {
    const answer = held<{ body: unknown }>();
    const calls = fakeApi({ "GET /api/status": status(), [DETAIL]: detail(), [DECIDE]: () => answer.promise });
    openAt(PATH);
    const user = userEvent.setup();

    expect(await screen.findByRole("heading", { level: 1, name: "formatLegacyDate" })).toBeTruthy();
    const approve = screen.getByRole("button", { name: "Approve removal" });
    await user.click(approve);
    expect(calls).toContainEqual({ method: "POST", path: `/api/units/${UNIT}/decision`, body: { decision: "approved" } });
    expect(approve.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Reject, keep it" }).hasAttribute("disabled")).toBe(true);

    const loads = calls.filter(({ path }) => path.startsWith("/api/findings/")).length;
    answer.release({ body: { message: "Approved. The crew opens a draft pull request." } });
    expect(await screen.findByText("Approved. The crew opens a draft pull request.")).toBeTruthy();
    await waitFor(() => expect(calls.filter(({ path }) => path.startsWith("/api/findings/"))).toHaveLength(loads + 1));
  });

  it("keeps the code", async () => {
    const calls = fakeApi({ "GET /api/status": status(), [DETAIL]: detail(), [DECIDE]: { message: "Kept." } });
    openAt(PATH);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Reject, keep it" }));
    expect(await screen.findByText("Kept.")).toBeTruthy();
    expect(calls).toContainEqual({ method: "POST", path: `/api/units/${UNIT}/decision`, body: { decision: "rejected" } });
  });

  it("says which decision counts when another came first", async () => {
    fakeApi({
      "GET /api/status": status(),
      [DETAIL]: detail(),
      [DECIDE]: () => ({ status: 409, body: { error: "Already decided", current: "rejected" } }),
    });
    openAt(PATH);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Approve removal" }));
    expect(await screen.findByText("Not stored: Someone decided first: the change was kept, and that decision counts.")).toBeTruthy();
  });

  it("shows a decision that was made, without the buttons", async () => {
    fakeApi({
      "GET /api/status": status(),
      [DETAIL]: detail({ needsDecision: false, decision: { decision: "approved", decidedAt: "2026-12-17T03:00:00.000Z" } }),
    });
    openAt(PATH);
    expect(await screen.findByText(/^Approved on /)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve removal" })).toBeNull();
  });

  it("shows code from a repository as text, so that nothing in it runs", async () => {
    const hostile = '<script>window.ran = true</script><img src=x onerror="window.ran = true">';
    const patch = {
      unitKey: UNIT,
      branch: "dead-code/x",
      baseCommit: COMMIT,
      commit: "b".repeat(40),
      files: ["src/lib/dates.ts"],
      diff: `--- a/src/lib/dates.ts\n+++ b/src/lib/dates.ts\n-${hostile}\n+export {};`,
      added: 1,
      removed: 1,
      tirionSession: "sess_1",
      vortex: "clean" as const,
    };
    fakeApi({
      "GET /api/status": status(),
      [DETAIL]: detail({
        finding: finding({ symbol: hostile, detail: hostile, reasons: [hostile] }),
        unit: unit({ patch, audit: { approved: true, reasons: [hostile] } }),
      }),
    });
    openAt(PATH);

    expect(await screen.findByRole("heading", { level: 1, name: hostile })).toBeTruthy();
    expect(screen.getByText(`-${hostile}`)).toBeTruthy();
    expect(document.querySelectorAll("main script, main img")).toHaveLength(0);
    expect((window as unknown as { ran?: boolean }).ran).toBeUndefined();
  });

  it.each([
    ["https://github.com/owner/harbour-ui/pull/48", true],
    ["git://github.com/owner/harbour-ui/pull/48", false],
    ["https://github.com.evil.example/pull/48", false],
    ["javascript:alert(1)", false],
  ])("links the pull request %s only if it is on GitHub over https", async (url, isLinked) => {
    fakeApi({ "GET /api/status": status(), [DETAIL]: detail({ needsDecision: false, pr: pr(url) }) });
    openAt(PATH);
    await screen.findByText(/#48/);
    expect(screen.queryByRole("link", { name: "#48 on GitHub" }) !== null).toBe(isLinked);
  });

  it("shows the evidence, the opinion, the checks before and after, and the audit", async () => {
    const check = (name: "types" | "tests", status: "pass" | "fail", tests?: number) => ({
      name,
      status,
      ms: 10,
      tail: "",
      ...(tests !== undefined && { tests }),
    });
    fakeApi({
      "GET /api/status": status(),
      [DETAIL]: detail({
        finding: finding({
          report: {
            key: KEY,
            compilerRefs: [{ path: "src/lib/dates.test.ts", line: 2, text: "import { formatLegacyDate }" }],
            textMatches: [],
            testOnly: true,
            dynamicReach: false,
            entryPoint: false,
            unresolved: [],
          },
          opinion: { summary: "Only a test uses it.", objections: ["A script might call it"], cap: "medium" },
        }),
        unit: unit({
          validation: { ok: false, baseline: [check("types", "pass"), check("tests", "pass", 318)], after: [check("types", "pass"), check("tests", "fail", 317)] },
          audit: { approved: false, reasons: ["A test breaks."] },
        }),
      }),
    });
    openAt(PATH);

    expect(await screen.findByText("src/lib/dates.test.ts:2")).toBeTruthy();
    expect(screen.getByText("Only a test uses it.")).toBeTruthy();
    expect(screen.getByText("A script might call it")).toBeTruthy();
    expect(screen.getByRole("row", { name: "tests Pass, 318 tests Fail, 317 tests" })).toBeTruthy();
    expect(screen.getAllByText("The checks are worse than before.").length).toBeGreaterThan(0);
    expect(screen.getByText("Refused. A test breaks.")).toBeTruthy();
  });

  it("shows a missing finding as an error", async () => {
    fakeApi({ "GET /api/status": status(), [DETAIL]: () => ({ status: 404, body: { error: "There is no finding 0123456789ab" } }) });
    openAt(PATH);
    expect((await screen.findByText(/Could not load the finding/)).textContent).toContain("There is no finding 0123456789ab");
  });

  it("shows a loading line until the finding comes", async () => {
    const answer = held<{ body: unknown }>();
    fakeApi({ "GET /api/status": status(), [DETAIL]: () => answer.promise });
    openAt(PATH);
    expect(await screen.findByText("Loading the finding…")).toBeTruthy();
    answer.release({ body: detail() });
    expect(await screen.findByRole("heading", { level: 1, name: "formatLegacyDate" })).toBeTruthy();
  });
});
