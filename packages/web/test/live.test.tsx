// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { parseRoute } from "../src/route.ts";
import { safePrUrl } from "../src/ui.tsx";
import { KEY, REPO, detail, fakeApi, openAt, report, shift, status } from "./helpers.tsx";

/** A stand-in for the browser's EventSource, which jsdom does not have. */
class FakeSource {
  static readonly CLOSED = 2;
  static readonly opened: FakeSource[] = [];
  readonly url: string;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((message: { lastEventId: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeSource.opened.push(this);
  }

  close(): void {
    this.closed = true;
  }
}

const statusCalls = (calls: { path: string }[]) => calls.filter(({ path }) => path === "/api/status").length;

describe("routes", () => {
  it.each([
    ["/", { name: "centre" }],
    ["/findings/owner%2Fname.js/0123456789ab", { name: "finding", repo: "owner/name.js", key: "0123456789ab" }],
    ["/report/shift.1", { name: "report", shiftId: "shift.1" }],
    ["/findings/only-one", { name: "missing", path: "/findings/only-one" }],
    ["/findings/%E0%A4%A/x", { name: "missing", path: "/findings/%E0%A4%A/x" }],
    ["/report/", { name: "missing", path: "/report/" }],
  ])("reads %s", (path, route) => {
    expect(parseRoute(path)).toEqual(route);
  });

  it("refuses addresses that are not valid URLs", () => {
    expect(safePrUrl("not a url")).toBeUndefined();
  });

  it("shows an unknown address as a missing screen with a way back", async () => {
    fakeApi({ "GET /api/status": status() });
    openAt("/nowhere");
    expect(await screen.findByRole("heading", { level: 1, name: "There is no such screen" })).toBeTruthy();
  });

  it("follows a link inside the dashboard without loading the page again", async () => {
    fakeApi({ "GET /api/status": status({ latestShift: shift() }), "GET /api/shifts/s1/report": report() });
    openAt("/nowhere");
    await userEvent.setup().click(await screen.findByRole("link", { name: "Morning Report" }));
    expect(location.pathname).toBe("/report/s1");
    expect(await screen.findByRole("heading", { name: "How the night went" })).toBeTruthy();
  });
});

describe("live updates", () => {
  it("opens the stream after the newest event, and loads again at most once a second however many events come", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    FakeSource.opened.length = 0;
    vi.stubGlobal("EventSource", FakeSource);
    const calls = fakeApi({ "GET /api/status": status({ lastEvent: 41 }) });
    openAt("/nowhere");
    await screen.findByText("There is no such screen");
    await vi.waitFor(() => expect(FakeSource.opened).toHaveLength(1));
    const [source] = FakeSource.opened;
    expect(source?.url).toBe("/api/events/stream?after=41");

    act(() => source?.onopen?.());
    expect(await screen.findByText("Live")).toBeTruthy();
    const before = statusCalls(calls);
    act(() => {
      for (const id of ["42", "43", "44"]) source?.onmessage?.({ lastEventId: id });
    });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(statusCalls(calls)).toBe(before + 1);
    act(() => source?.onmessage?.({ lastEventId: "45" }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(statusCalls(calls)).toBe(before + 2);
  });

  it("asks every 5 seconds while the stream is lost, and opens it again from the last event it had", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    FakeSource.opened.length = 0;
    vi.stubGlobal("EventSource", FakeSource);
    const calls = fakeApi({ "GET /api/status": status({ lastEvent: 7 }) });
    openAt("/nowhere");
    await vi.waitFor(() => expect(FakeSource.opened).toHaveLength(1));
    const [source] = FakeSource.opened;
    act(() => source?.onmessage?.({ lastEventId: "9" }));
    if (source) source.readyState = FakeSource.CLOSED;
    act(() => source?.onerror?.());
    expect(await screen.findByText("Updates every 5 s")).toBeTruthy();

    const before = statusCalls(calls);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(statusCalls(calls)).toBeGreaterThanOrEqual(before + 2);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(FakeSource.opened.map(({ url }) => url)).toEqual(["/api/events/stream?after=7", "/api/events/stream?after=9"]);
  });

  it("polls without a stream in a browser that has none", async () => {
    fakeApi({ "GET /api/status": status() });
    openAt("/nowhere");
    expect(await screen.findByText("Updates every 5 s")).toBeTruthy();
  });

  it("keeps what it showed when loading again fails, and says that it is out of date", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let isUp = true;
    fakeApi({
      "GET /api/status": status(),
      [`GET /api/findings/${KEY}?repo=${encodeURIComponent(REPO)}`]: () =>
        isUp ? { body: detail() } : { status: 500, body: { error: "The store is locked" } },
    });
    openAt(`/findings/${encodeURIComponent(REPO)}/${KEY}`);
    expect(await screen.findByRole("heading", { level: 1, name: "formatLegacyDate" })).toBeTruthy();

    isUp = false;
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect((await screen.findByText(/^Not up to date: The store is locked/)).textContent).toContain("What you see is from");
    expect(screen.getByRole("heading", { level: 1, name: "formatLegacyDate" })).toBeTruthy();
  });

  it("says when the API answers in a form the page does not know", async () => {
    fakeApi({ "GET /api/status": { crew: "sideways" } });
    openAt("/");
    expect((await screen.findByRole("alert")).textContent).toContain("in a form that this page does not know");
  });
});
