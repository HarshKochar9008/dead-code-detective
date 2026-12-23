// @vitest-environment jsdom
import { voiceScript } from "@dcd/contracts/browser";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fakeApi, openAt, report, status } from "./helpers.tsx";

class FakeUtterance {
  readonly text: string;
  rate = 1;
  lang = "";
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

/** A browser voice that remembers what it was asked to say, and lets the test say when each line starts or ends. */
class FakeVoice {
  said: FakeUtterance[] = [];
  paused = false;
  speak = (utterance: FakeUtterance) => this.said.push(utterance);
  pause = () => (this.paused = true);
  resume = () => (this.paused = false);
  cancel = vi.fn(() => (this.said = []));
}

function withVoice(): FakeVoice {
  const voice = new FakeVoice();
  vi.stubGlobal("speechSynthesis", voice);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  return voice;
}

async function openReport() {
  fakeApi({ "GET /api/status": status(), "GET /api/shifts/s1/report": report() });
  openAt("/report/s1");
  return screen.findByRole("button", { name: "Listen to the report" });
}

describe("listening to the Morning Report", () => {
  it("reads the report aloud a sentence at a time, and shows which one it reads", async () => {
    const voice = withVoice();
    fireEvent.click(await openReport());

    const lines = voiceScript(report());
    expect(voice.said.map(({ text }) => text)).toEqual(lines);
    act(() => {
      voice.said[1]?.onstart?.();
    });
    expect(screen.getByText(lines[1] ?? "").getAttribute("aria-current")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(voice.paused).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(voice.paused).toBe(false);

    act(() => {
      voice.said.at(-1)?.onend?.();
    });
    expect(screen.getByRole("button", { name: "Listen to the report" })).toBeTruthy();
  });

  it("reads at the chosen speed, and stops", async () => {
    const voice = withVoice();
    const listen = await openReport();
    fireEvent.click(screen.getByRole("button", { name: "1.5×" }));
    expect(screen.getByRole("button", { name: "1.5×" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(listen);
    expect(voice.said.every(({ rate }) => rate === 1.5)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(voice.cancel).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });

  it("says why it stopped when the voice fails, but not when it was stopped", async () => {
    const voice = withVoice();
    fireEvent.click(await openReport());
    act(() => {
      voice.said[0]?.onerror?.({ error: "interrupted" });
    });
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => {
      voice.said[0]?.onerror?.({ error: "synthesis-failed" });
    });
    expect(screen.getByRole("alert").textContent).toContain("synthesis-failed");
  });

  it("says so when the browser has no voice, and the written report stays", async () => {
    fakeApi({ "GET /api/status": status(), "GET /api/shifts/s1/report": report() });
    openAt("/report/s1");
    const button = await screen.findByRole("button", { name: "Listen to the report" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("This browser cannot read aloud.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });
});
