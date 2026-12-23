import { type Report, voiceScript } from "@dcd/contracts/browser";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { Button, Icon, Notice } from "../ui.tsx";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
type Speed = (typeof SPEEDS)[number];
/** What the browser reports when speech was cut off on purpose, by Stop or by leaving the page. */
const STOPPED_ON_PURPOSE = new Set(["interrupted", "canceled"]);

/** The browser's own voice, if it has one. Nothing is installed or sent anywhere. */
function browserVoice(): SpeechSynthesis | undefined {
  return "speechSynthesis" in globalThis && "SpeechSynthesisUtterance" in globalThis ? globalThis.speechSynthesis : undefined;
}

/** How far a line is from the one being read: the one being read, its neighbours, or out of sight. */
const LINE_LOOKS = {
  current: "scale-100 font-semibold text-ink opacity-100",
  near: "scale-[0.78] text-muted opacity-60",
  far: "scale-[0.78] text-muted opacity-0",
} as const;

/**
 * Subtitles: the sentence being read, big, with the one before and the one after small and faded. The lines slide up as the
 * voice goes on. Only transform and opacity change, so the layout stays put and the slide is measured once per line.
 */
function Subtitles({ lines, current }: Readonly<{ lines: string[]; current: number }>) {
  const frame = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLLIElement | null)[]>([]);
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    const item = items.current[current];
    const box = frame.current;
    if (!item || !box) return;
    setOffset(box.clientHeight / 2 - (item.offsetTop + item.offsetHeight / 2));
  }, [current, lines]);
  return (
    <div
      ref={frame}
      className="relative h-36 overflow-hidden [mask-image:linear-gradient(transparent,#000_22%,#000_78%,transparent)]"
    >
      <ol
        className="transition-transform duration-500 ease-out motion-reduce:transition-none"
        style={{ transform: `translateY(${offset}px)` }}
      >
        {lines.map((line, index) => {
          let look: keyof typeof LINE_LOOKS = "far";
          if (index === current) look = "current";
          else if (Math.abs(index - current) === 1) look = "near";
          return (
            <li
              key={line}
              ref={(node) => {
                items.current[index] = node;
              }}
              aria-current={index === current}
              aria-hidden={look === "far"}
              className={`origin-left py-1 text-heading leading-snug transition duration-500 ease-out motion-reduce:transition-none ${LINE_LOOKS[look]}`}
            >
              {line}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

type State = { kind: "idle" } | { kind: "playing" | "paused"; line: number };

/** Reads the morning report aloud: with the speech service in .env when it is set up, else the browser's own voice. */
export function Listen({ report }: Readonly<{ report: Report }>) {
  const voice = browserVoice();
  const lines = voiceScript(report);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [speed, setSpeed] = useState<Speed>(1);
  const [failure, setFailure] = useState<string | null>(null);
  // Whether the speech service in .env reads, once the API has said.
  const [service, setService] = useState<boolean>();
  const [making, setMaking] = useState(false);
  // The speech service's reading, while it plays or is paused.
  const sound = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    api.integrations().then(({ voice: { on } }) => setService(on), () => setService(false));
  }, []);
  // Leaving the page stops the voice.
  useEffect(() => () => voice?.cancel(), [voice]);
  useEffect(() => () => sound.current?.pause(), []);

  // Each reading has a number. Sentences of an older reading, cancelled for a new speed, may still report; they are ignored.
  const reading = useRef(0);
  // A speed chosen while paused is used when the voice goes on.
  const respeak = useRef(false);
  // Where the voice is: the sentence, and the first letter of the word it says. A voice that does not tell its words
  // leaves the letter at the start of the sentence.
  const at = useRef({ line: 0, char: 0 });

  /** Reads from letter `char` of sentence `from` to the end at `rate`, as a new reading. */
  function speakFrom(from: number, rate: number, char = 0) {
    if (!voice) return;
    const mine = ++reading.current;
    voice.cancel();
    at.current = { line: from, char };
    lines.slice(from).forEach((whole, offset) => {
      const line = from + offset;
      const start = offset === 0 ? char : 0;
      const utterance = new SpeechSynthesisUtterance(whole.slice(start));
      utterance.rate = rate;
      utterance.lang = "en-GB";
      utterance.onstart = () => {
        if (mine !== reading.current) return;
        at.current = { line, char: start };
        setState((now) => (now.kind === "idle" ? now : { ...now, line }));
      };
      utterance.onboundary = ({ name, charIndex }) => {
        if (mine === reading.current && name === "word") at.current = { line, char: start + charIndex };
      };
      if (line === lines.length - 1) utterance.onend = () => mine === reading.current && setState({ kind: "idle" });
      utterance.onerror = ({ error }) => {
        if (mine !== reading.current || STOPPED_ON_PURPOSE.has(error)) return;
        setFailure(`The voice stopped: ${error}.`);
        setState({ kind: "idle" });
      };
      voice.speak(utterance);
    });
  }

  /**
   * Plays the speech service's reading of sentence `line`, and asks for the next one while it plays, so the first is heard
   * as soon as it is made. The speed is the player's rate, so nothing is made again.
   */
  function playSound(line: number, rate: number, playing = new Audio(api.voiceUrl(report.shiftId, line))) {
    sound.current = playing;
    playing.playbackRate = rate;
    let next: HTMLAudioElement | undefined;
    playing.onplaying = () => {
      setMaking(false);
      setState((now) => (now.kind === "idle" ? now : { ...now, line }));
      // Asked for only once this one plays, so the speech service makes the sentences in turn.
      if (line + 1 < lines.length) next ??= new Audio(api.voiceUrl(report.shiftId, line + 1));
    };
    playing.onended = () => {
      if (sound.current !== playing) return;
      if (line + 1 < lines.length) playSound(line + 1, playing.playbackRate, next);
      else stop();
    };
    const fail = () => {
      if (sound.current !== playing) return;
      sound.current = null;
      setMaking(false);
      const instead = voice ? ", so the browser's voice reads it" : "";
      setFailure(`The speech service could not read the report${instead}. Make the voice note under Integrations to see why.`);
      if (voice) speakFrom(line, playing.playbackRate);
      else setState({ kind: "idle" });
    };
    playing.onerror = fail;
    // A sentence asked for ahead may have failed before it was its turn. Any other failure says so through onerror.
    if (playing.error) fail();
    else playing.play().catch(() => undefined);
  }

  function play() {
    setFailure(null);
    respeak.current = false;
    setState({ kind: "playing", line: 0 });
    if (service) {
      setMaking(true);
      playSound(0, speed);
    } else speakFrom(0, speed);
  }

  /** Where to go on after a change of speed: the word being said, in the sentence being read. */
  function goOnAt(line: number): number {
    return at.current.line === line ? at.current.char : 0;
  }

  /** A browser cannot change the speed of a sentence it is saying, so it goes on at the word it was saying, at the new speed. */
  function changeSpeed(next: Speed) {
    setSpeed(next);
    if (sound.current) sound.current.playbackRate = next;
    else if (state.kind === "playing") speakFrom(state.line, next, goOnAt(state.line));
    else if (state.kind === "paused") respeak.current = true;
  }

  function pauseOrResume() {
    if (state.kind === "idle") return;
    const playing = sound.current;
    if (state.kind === "playing") {
      if (playing) playing.pause();
      else voice?.pause();
      setState({ ...state, kind: "paused" });
      return;
    }
    if (playing) {
      playing.play().catch(() => undefined);
    } else {
      voice?.resume();
      if (respeak.current) {
        respeak.current = false;
        speakFrom(state.line, speed, goOnAt(state.line));
      }
    }
    setState({ ...state, kind: "playing" });
  }

  function stop() {
    reading.current++;
    voice?.cancel();
    sound.current?.pause();
    sound.current = null;
    setMaking(false);
    setState({ kind: "idle" });
  }

  return (
    <section aria-label="Listen to the report" className="card flex flex-col gap-3 p-5">
      <header className="flex items-baseline justify-between gap-4">
        <p className="text-subhead font-bold">Listen to the report</p>
        <span className="text-sm text-muted">{lines.length === 1 ? "1 sentence" : `${lines.length} sentences`}</span>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        {state.kind === "idle" ? (
          <Button primary onClick={play} disabled={service === undefined || (!voice && !service)}>
            <Icon name="play" /> Play
          </Button>
        ) : (
          <>
            <Button primary onClick={pauseOrResume}>
              <Icon name={state.kind === "playing" ? "pause" : "play"} />
              {state.kind === "playing" ? "Pause" : "Resume"}
            </Button>
            <Button onClick={stop}>
              <Icon name="stop" />
              Stop
            </Button>
          </>
        )}
      </div>
      <div className="flex items-center gap-3">
        <span id="listen-speed" className="text-sm text-muted">
          Speed
        </span>
        <div role="group" aria-labelledby="listen-speed" className="flex overflow-hidden rounded-[6px] border border-line">
          {SPEEDS.map((each) => (
            <button
              key={each}
              type="button"
              aria-pressed={speed === each}
              onClick={() => changeSpeed(each)}
              className="min-h-8 border-l border-line px-2.5 font-mono text-xs first:border-l-0 hover:bg-soft aria-pressed:bg-ink aria-pressed:text-sheet"
            >
              {each}×
            </button>
          ))}
        </div>
      </div>
      {!voice && !service && <p className="text-sm text-muted">This browser cannot read aloud.</p>}
      {making && (
        <p role="status" className="text-sm text-muted">
          The speech service is making the voice…
        </p>
      )}
      {failure && (
        <div className="mt-2">
          <Notice tone="critical" role="alert">
            {failure}
          </Notice>
        </div>
      )}
      {state.kind !== "idle" && <Subtitles lines={lines} current={state.line} />}
    </section>
  );
}
