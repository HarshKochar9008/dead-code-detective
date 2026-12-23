import { type Report, voiceScript } from "@dcd/contracts/browser";
import { useEffect, useState } from "react";
import { Button, Notice } from "../ui.tsx";

const SPEEDS = [1, 1.25, 1.5] as const;
type Speed = (typeof SPEEDS)[number];
/** What the browser reports when speech was cut off on purpose, by Stop or by leaving the page. */
const STOPPED_ON_PURPOSE = new Set(["interrupted", "canceled"]);

/** The browser's own voice, if it has one. Nothing is installed or sent anywhere. */
function browserVoice(): SpeechSynthesis | undefined {
  return "speechSynthesis" in globalThis && "SpeechSynthesisUtterance" in globalThis ? globalThis.speechSynthesis : undefined;
}

type State = { kind: "idle" } | { kind: "playing" | "paused"; line: number };

/** Reads the morning report aloud with the browser's built-in voice, one sentence at a time. */
export function Listen({ report }: Readonly<{ report: Report }>) {
  const voice = browserVoice();
  const lines = voiceScript(report);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [speed, setSpeed] = useState<Speed>(1);
  const [failure, setFailure] = useState<string | null>(null);

  // Leaving the page stops the voice.
  useEffect(() => () => voice?.cancel(), [voice]);

  function play() {
    if (!voice) return;
    voice.cancel();
    setFailure(null);
    setState({ kind: "playing", line: 0 });
    lines.forEach((text, line) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = speed;
      utterance.lang = "en-GB";
      utterance.onstart = () => setState((now) => (now.kind === "idle" ? now : { ...now, line }));
      if (line === lines.length - 1) utterance.onend = () => setState({ kind: "idle" });
      utterance.onerror = ({ error }) => {
        if (STOPPED_ON_PURPOSE.has(error)) return;
        setFailure(`The voice stopped: ${error}.`);
        setState({ kind: "idle" });
      };
      voice.speak(utterance);
    });
  }

  function pauseOrResume() {
    if (!voice || state.kind === "idle") return;
    if (state.kind === "playing") voice.pause();
    else voice.resume();
    setState({ ...state, kind: state.kind === "playing" ? "paused" : "playing" });
  }

  function stop() {
    voice?.cancel();
    setState({ kind: "idle" });
  }

  return (
    <section aria-label="Listen to the report" className="mt-5 max-w-3xl">
      <div className="flex flex-wrap items-center gap-2">
        {state.kind === "idle" ? (
          <Button primary onClick={play} disabled={!voice}>
            Listen to the report
          </Button>
        ) : (
          <>
            <Button primary onClick={pauseOrResume}>
              {state.kind === "playing" ? "Pause" : "Resume"}
            </Button>
            <Button onClick={stop}>Stop</Button>
          </>
        )}
        <span className="ml-1 text-sm text-muted">Speed</span>
        {SPEEDS.map((each) => (
          <button
            key={each}
            type="button"
            aria-pressed={speed === each}
            disabled={state.kind !== "idle"}
            onClick={() => setSpeed(each)}
            className={`h-9 rounded-full px-3 text-sm font-medium transition disabled:opacity-50 ${speed === each ? "bg-ink text-on-ink" : "border border-line-strong text-ink"}`}
          >
            {each}×
          </button>
        ))}
      </div>
      {!voice && <p className="mt-2 text-sm text-muted">This browser cannot read aloud.</p>}
      {failure && (
        <div className="mt-2">
          <Notice tone="critical" role="alert">
            {failure}
          </Notice>
        </div>
      )}
      {state.kind !== "idle" && (
        <ol className="mt-3 space-y-1 text-sm">
          {lines.map((line, index) => (
            <li key={line} aria-current={index === state.line} className={index === state.line ? "font-medium text-ink" : "text-muted"}>
              {line}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
