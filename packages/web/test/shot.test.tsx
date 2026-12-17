// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENTERED_KEY, Entry } from "../src/Entry.tsx";
import { BLUR_AT_MS, COOLDOWN_MS, GunLogo, LEAVE_AT_MS, ShotMark } from "../src/shot.tsx";
import { fakeApi, status } from "./helpers.tsx";

const empty = { items: [], total: 0, limit: 50, offset: 0 };
const api = {
  "GET /api/status": status(),
  "GET /api/repos": { items: [] },
  "GET /api/findings": empty,
  "GET /api/events": { items: [], next: 0, last: 0 },
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("the mark's shot", () => {
  it("fires a bullet, blurs the dashboard away and opens the front door at two seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sessionStorage.setItem(ENTERED_KEY, "yes");
    fakeApi(api);
    render(<Entry />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(await screen.findByRole("button", { name: "Back to the front door" }));
    expect(document.querySelector(".bullet-fly")).not.toBeNull();
    expect(document.querySelector(".page-out")).toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(BLUR_AT_MS));
    expect(document.querySelector(".page-out")).not.toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(LEAVE_AT_MS - BLUR_AT_MS));
    expect(screen.getByRole("group", { name: "Noughts and crosses" })).toBeTruthy();
    expect(document.querySelector(".page-in")).not.toBeNull();
    expect(sessionStorage.getItem(ENTERED_KEY)).toBeNull();
  });

  it("fires once however often it is clicked, and goes at once when motion is reduced", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const leave = vi.fn();
    const blur = vi.fn();
    const { unmount } = render(<ShotMark onLeave={leave} onBlur={blur} />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const mark = screen.getByRole("button", { name: "Back to the front door" });
    await user.click(mark);
    await user.click(mark);
    await act(() => vi.advanceTimersByTimeAsync(LEAVE_AT_MS));
    expect([blur.mock.calls.length, leave.mock.calls.length]).toEqual([1, 1]);
    unmount();

    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    render(<ShotMark onLeave={leave} onBlur={blur} />);
    await user.click(screen.getByRole("button", { name: "Back to the front door" }));
    expect(leave).toHaveBeenCalledTimes(2);
    expect(blur).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".bullet-fly")).toBeNull();
  });

  it("fires the front door's gun with its sound, at most once a second", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    render(<GunLogo />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gun = screen.getByRole("button", { name: "Fire the 007 gun" });

    await user.click(gun);
    await user.click(gun);
    expect(play).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(".bullet-fly")).toHaveLength(1);
    expect(gun.querySelector(".recoil")).not.toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(COOLDOWN_MS));
    expect(document.querySelectorAll(".bullet-fly")).toHaveLength(0);
    await user.click(gun);
    expect(play).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll(".bullet-fly")).toHaveLength(1);
    play.mockRestore();
  });

  it("only sounds when motion is reduced, and goes on when the browser refuses the sound", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new Error("not allowed"));
    render(<GunLogo />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Fire the 007 gun" }));
    expect(play).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".bullet-fly")).toBeNull();
    play.mockRestore();
  });

  it("still fires where there is no audio at all", async () => {
    vi.stubGlobal("Audio", () => {
      throw new Error("no audio");
    });
    render(<GunLogo />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Fire the 007 gun" }));
    expect(document.querySelector(".bullet-fly")).not.toBeNull();
  });
});
