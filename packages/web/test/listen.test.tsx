// @vitest-environment jsdom
import { voiceScript } from "@dcd/contracts/browser";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fakeApi, openAt, report, status } from "./helpers.tsx";

class FakeUtterance {
  readonly text: string;
  rate = 1;
  lang = "";
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onboundary: ((event: { name: string; charIndex: number }) => void) | null = null;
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

/** An <audio> that remembers what it was given, and lets the test say when it plays, moves on, ends or fails. */
class FakeAudio {
  static readonly made: FakeAudio[] = [];
  readonly src: string;
  playbackRate = 1;
  paused = true;
  error: { code: number } | null = null;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(src: string) {
    this.src = src;
    FakeAudio.made.push(this);
  }
  play = () => {
    this.paused = false;
    return Promise.resolve();
  };
  pause = () => {
    this.paused = true;
  };
}

function withService(): FakeAudio[] {
  FakeAudio.made.length = 0;
  vi.stubGlobal("Audio", FakeAudio);
  return FakeAudio.made;
}

const SERVICE = { voice: { on: true, service: "127.0.0.1:4311", problem: null }, discord: { on: false, problem: null, channel: null, channelProblem: null } };

/** The report, once Play knows which voice reads: the speech service if `integrations` has it on, else the browser's. */
async function openReport(integrations?: typeof SERVICE) {
  fakeApi({ "GET /api/status": status(), "GET /api/shifts/s1/report": report(), ...(integrations && { "GET /api/integrations": integrations }) });
  openAt("/report/s1");
  const play = await screen.findByRole("button", { name: "Play" });
  await waitFor(() => expect((play as HTMLButtonElement).disabled).toBe(false));
  return play;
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
    // Subtitles: the line being read and its two neighbours are shown, the rest are out of sight.
    const shown = lines.filter((line) => screen.getByText(line).getAttribute("aria-hidden") !== "true");
    expect(shown).toEqual(lines.slice(0, 3));

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(voice.paused).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(voice.paused).toBe(false);

    act(() => {
      voice.said.at(-1)?.onend?.();
    });
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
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

  it("changes speed in the middle of a sentence, going on at the word being said", async () => {
    const voice = withVoice();
    fireEvent.click(await openReport());
    const lines = voiceScript(report());
    const line = lines[2] ?? "";
    const word = line.indexOf(" ", 4) + 1;
    act(() => {
      voice.said[2]?.onstart?.();
      voice.said[2]?.onboundary?.({ name: "word", charIndex: word });
    });
    fireEvent.click(screen.getByRole("button", { name: "1.5×" }));
    expect(voice.said.map(({ text }) => text)).toEqual([line.slice(word), ...lines.slice(3)]);

    // A word of the rest counts from where the rest began, so a second change goes on from the right place too.
    const again = line.indexOf(" ", word + 1) + 1;
    act(() => {
      voice.said[0]?.onboundary?.({ name: "word", charIndex: again - word });
    });
    fireEvent.click(screen.getByRole("button", { name: "2×" }));
    expect(voice.said[0]?.text).toBe(line.slice(again));
    expect(screen.getByText(line).getAttribute("aria-current")).toBe("true");
  });

  it("changes speed while it reads: the sentence being read starts again at the new speed, and it goes on from there", async () => {
    const voice = withVoice();
    fireEvent.click(await openReport());
    const lines = voiceScript(report());
    const first = voice.said;
    act(() => {
      first[2]?.onstart?.();
    });

    fireEvent.click(screen.getByRole("button", { name: "2×" }));
    expect(screen.getByRole("button", { name: "2×" }).getAttribute("aria-pressed")).toBe("true");
    expect(voice.said.map(({ text }) => text)).toEqual(lines.slice(2));
    expect(voice.said.every(({ rate }) => rate === 2)).toBe(true);
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();

    // The sentences of the old speed are cancelled: what they say late changes nothing.
    act(() => {
      first.at(-1)?.onend?.();
      first[3]?.onstart?.();
    });
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(screen.getByText(lines[2] ?? "").getAttribute("aria-current")).toBe("true");
  });

  it("keeps a new speed chosen while paused for when it goes on", async () => {
    const voice = withVoice();
    fireEvent.click(await openReport());
    act(() => {
      voice.said[1]?.onstart?.();
    });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "0.75×" }));
    expect(voice.paused).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(voice.paused).toBe(false);
    expect(voice.said[0]?.text).toBe(voiceScript(report())[1]);
    expect(voice.said.every(({ rate }) => rate === 0.75)).toBe(true);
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

  it("plays the speech service's reading a sentence at a time, asking for the next while one plays", async () => {
    const made = withService();
    fireEvent.click(await openReport(SERVICE));
    const lines = voiceScript(report());
    const [first] = made;
    expect(first?.src).toBe("/api/shifts/s1/voice?line=0");
    expect(screen.getByRole("status").textContent).toContain("making the voice");
    expect(made).toHaveLength(1);

    act(() => {
      first?.onplaying?.();
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText(lines[0] ?? "").getAttribute("aria-current")).toBe("true");
    expect(made.map(({ src }) => src)).toEqual(["/api/shifts/s1/voice?line=0", "/api/shifts/s1/voice?line=1"]);

    // The speed is the player's rate: nothing is made again, and the next sentence keeps it.
    fireEvent.click(screen.getByRole("button", { name: "1.5×" }));
    expect(first?.playbackRate).toBe(1.5);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(first?.paused).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(first?.paused).toBe(false);
    act(() => {
      first?.onended?.();
    });
    const second = made[1];
    expect(second?.paused).toBe(false);
    expect(second?.playbackRate).toBe(1.5);
    act(() => {
      second?.onplaying?.();
    });
    expect(screen.getByText(lines[1] ?? "").getAttribute("aria-current")).toBe("true");

    for (let line = 1; line < lines.length; line++) {
      act(() => {
        made[line]?.onplaying?.();
        made[line]?.onended?.();
      });
    }
    expect(made).toHaveLength(lines.length);
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  });

  it("goes on with the browser's voice from the sentence the speech service could not read", async () => {
    const voice = withVoice();
    const made = withService();
    fireEvent.click(await openReport(SERVICE));
    act(() => {
      made[0]?.onplaying?.();
    });
    Object.assign(made[1] ?? {}, { error: { code: 4 } });
    act(() => {
      made[0]?.onended?.();
    });
    expect(screen.getByRole("alert").textContent).toContain("so the browser's voice reads it");
    expect(voice.said.map(({ text }) => text)).toEqual(voiceScript(report()).slice(1));
  });

  it("reads with the browser's voice instead when the speech service cannot, and says so", async () => {
    const voice = withVoice();
    const made = withService();
    fireEvent.click(await openReport(SERVICE));
    act(() => {
      made[0]?.onerror?.();
    });
    expect(screen.getByRole("alert").textContent).toContain("so the browser's voice reads it");
    expect(voice.said.map(({ text }) => text)).toEqual(voiceScript(report()));
  });

  it("says so when the speech service cannot read and the browser has no voice", async () => {
    const made = withService();
    fireEvent.click(await openReport(SERVICE));
    act(() => {
      made[0]?.onerror?.();
    });
    expect(screen.getByRole("alert").textContent).toContain("could not read the report. Make the voice note");
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  });

  it("says so when the browser has no voice, and the written report stays", async () => {
    fakeApi({ "GET /api/status": status(), "GET /api/shifts/s1/report": report() });
    openAt("/report/s1");
    const button = await screen.findByRole("button", { name: "Play" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("This browser cannot read aloud.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });
});
