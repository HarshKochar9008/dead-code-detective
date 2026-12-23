import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Board, EMPTY, type Mark, outcomeOf, owlMove, place, winnerOf } from "./game.ts";
import { ThemeToggle } from "../theme.tsx";
import { Logo } from "./Logo.tsx";
import { type Mood, Owl } from "./Owl.tsx";
import "./landing.css";

/* The front door has its own colours, light and dark, in landing.css; amber is the one thing to press. */

/** Long enough to see the owl think, short enough not to wait for it. */
const OWL_THINKS_MS = 550;

const OUTCOME_WORDS = {
  X: "You beat the owl.",
  draw: "A draw.",
  O: "The owl wins this one. Play again.",
  playing: "",
} as const;

function cellLabel(index: number, mark: Mark | null, isWinning: boolean): string {
  const where = `Row ${Math.floor(index / 3) + 1}, column ${(index % 3) + 1}`;
  return `${where}: ${mark ?? "empty"}${isWinning ? ", in the winning line" : ""}`;
}

function moodOf(outcome: ReturnType<typeof outcomeOf>, isOwlTurn: boolean): Mood {
  if (outcome === "O") return "won";
  if (outcome === "X") return "lost";
  return isOwlTurn ? "thinking" : "idle";
}

function useGame() {
  const [board, setBoard] = useState<Board>(EMPTY);
  const [owlTurn, setOwlTurn] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const outcome = outcomeOf(board);
  const play = (index: number) => {
    if (owlTurn || outcome !== "playing" || board[index] !== null) return;
    const mine = place(board, index, "X");
    setBoard(mine);
    setFocus(index);
    if (outcomeOf(mine) !== "playing") return;
    setOwlTurn(true);
    timer.current = setTimeout(() => {
      const reply = owlMove(mine);
      setBoard(place(mine, reply, "O"));
      setFocus(reply);
      setOwlTurn(false);
    }, OWL_THINKS_MS);
  };
  const reset = () => {
    clearTimeout(timer.current);
    setBoard(EMPTY);
    setOwlTurn(false);
    setFocus(null);
  };
  return { board, owlTurn, focus, outcome, play, reset };
}

type Game = ReturnType<typeof useGame>;

function MarkIcon({ mark }: Readonly<{ mark: Mark }>) {
  return mark === "X" ? (
    <svg aria-hidden="true" viewBox="0 0 40 40" className="size-9">
      <path d="M9 9l22 22M31 9L9 31" stroke="var(--l-x)" strokeWidth="3.5" strokeLinecap="round" />
    </svg>
  ) : (
    <svg aria-hidden="true" viewBox="0 0 40 40" className="size-9">
      <circle cx="20" cy="20" r="11" fill="none" stroke="var(--l-o)" strokeWidth="3.5" />
    </svg>
  );
}

function Cell({ index, mark, isWinning, disabled, onPlay }: Readonly<{ index: number; mark: Mark | null; isWinning: boolean; disabled: boolean; onPlay: (index: number) => void }>) {
  return (
    <button
      type="button"
      aria-label={cellLabel(index, mark, isWinning)}
      disabled={disabled || mark !== null}
      onClick={() => onPlay(index)}
      className={`grid aspect-square place-items-center transition focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-[var(--l-amber)] ${isWinning ? "bg-[var(--l-win)]" : "bg-[var(--l-cell)] enabled:hover:bg-[var(--l-cell-hover)]"}`}
    >
      {mark && <MarkIcon mark={mark} />}
    </button>
  );
}

function GamePanel({ game }: Readonly<{ game: Game }>) {
  const { board, owlTurn, outcome, play, reset } = game;
  const winning = winnerOf(board)?.line ?? [];
  const started = board.some((mark) => mark !== null);
  let turn = "Pick any square to start.";
  if (owlTurn) turn = "The owl is thinking…";
  else if (started) turn = "Your move.";
  return (
    <div className="relative z-10 mx-auto max-w-[17rem] rounded-lg border border-[var(--l-border)] bg-[var(--l-raise)] p-3 shadow-[0_20px_50px_rgb(0_0_0/0.35)]">
      <p className="flex flex-col px-1 pb-2.5">
        <span className="text-sm font-bold">Play the night owl</span>
        <span className="mt-0.5 text-xs text-[var(--l-muted)]">You are crosses</span>
      </p>
      <div role="group" aria-label="Noughts and crosses" className="grid grid-cols-3 gap-[3px] bg-[var(--l-grid)]">
        {board.map((mark, index) => (
          <Cell key={index} index={index} mark={mark} isWinning={winning.includes(index)} disabled={owlTurn || outcome !== "playing"} onPlay={play} />
        ))}
      </div>
      <div className="flex min-h-10 items-center justify-between gap-2 px-1 pt-2.5">
        <p aria-live="polite" className="text-xs font-semibold">
          {outcome === "playing" ? turn : OUTCOME_WORDS[outcome]}
        </p>
        {outcome !== "playing" && (
          <button type="button" onClick={reset} className="shrink-0 rounded-md border border-[var(--l-border)] px-2.5 py-1 text-xs transition hover:border-[var(--l-amber)]">
            Play again
          </button>
        )}
      </div>
    </div>
  );
}

/** The way in. The game beside it is only for fun: it never stands in the way. */
function Actions({ onEnter }: Readonly<{ onEnter: () => void }>) {
  return (
    <div className="mt-8">
      <button
        type="button"
        onClick={onEnter}
        className="inline-flex h-12 items-center gap-2 rounded-md bg-[var(--l-amber)] px-6 text-base font-bold text-[var(--l-on-amber)] transition hover:bg-[var(--l-amber-hover)] active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--l-amber)]"
      >
        Enter the Command Centre
      </button>
      <p className="mt-5 text-sm text-[var(--l-muted)]">Or play a round against the night owl first.</p>
    </div>
  );
}

/** Lines of code, drawn as bars. The amber outlined line is the dead code the crew looks for. */
const CODE: { indent: number; bars: number[]; dead?: boolean }[] = [
  { indent: 0, bars: [14, 34, 10, 28] },
  { indent: 6, bars: [28, 22, 12] },
  { indent: 6, bars: [10, 36, 23, 28], dead: true },
  { indent: 12, bars: [26, 13] },
  { indent: 6, bars: [17, 52, 20] },
];

function CodeLines() {
  return (
    <div aria-hidden="true" className="mt-14 hidden max-w-xl space-y-2.5 sm:block">
      {CODE.map(({ indent, bars, dead }, row) => (
        <div key={row} className="flex gap-1.5" style={{ paddingLeft: `${indent * 4}px` }}>
          {bars.map((width, at) => (
            <span key={at} className={`h-2 rounded-[2px] ${dead ? "border border-[var(--l-dead)]" : "bg-[var(--l-bar)]"}`} style={{ width: `${width * 4}px` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

const PROMISES = [
  { title: "Draft pull requests by morning", text: "You choose the repositories and the hours. The crew works while your team sleeps and leaves a plain-language report." },
  { title: "Nothing merged without you", text: "The crew never merges and never touches the main branch. A person makes every final call." },
  { title: "Runs locally", text: "The crew runs on your own machine. If it restarts in the night, the crew carries on where it stopped." },
] as const;

function Icon({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="mt-0.5 size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

const AGENTS: { name: string; job: string; icon: ReactNode }[] = [
  {
    name: "Scout",
    job: "Surveys each repository and flags code that looks unused.",
    icon: (
      <>
        <circle cx="11" cy="11" r="6.5" />
        <path d="M20 20l-4.2-4.2" />
      </>
    ),
  },
  { name: "Archaeologist", job: "Digs through history and references for anything that still uses it.", icon: <path d="M4 6h16M6 10.5h12M8 15h8M10.5 19.5h3" /> },
  {
    name: "Investigator",
    job: "Weighs the evidence and gives a verdict with a confidence.",
    icon: <path d="M12 4v16M8 20h8M5 7h14M5 7l-2.5 6a2.5 2.5 0 0 0 5 0zM19 7l-2.5 6a2.5 2.5 0 0 0 5 0zM12 4l-1 1M12 4l1 1" />,
  },
  { name: "Cleaner", job: "Writes the smallest patch that removes the dead code.", icon: <path d="M19 4l-7 7M9.5 10.5l4 4M5 21c0-4 1.5-8 4.5-10.5l4 4C11 17.5 9 21 5 21zM7.5 17.5L5.5 19.5" /> },
  {
    name: "Test Engineer",
    job: "Runs the project's own checks before and after. A patch that makes anything worse is thrown away.",
    icon: <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7 15h10" />,
  },
  { name: "Auditor", job: "Reviews the change one last time and can refuse it, saying why.", icon: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4" /> },
];

/** The front door: what the crew is, the owl's game that opens the Command Centre, the crew's promises and its agents. */
export function Landing({ onEnter }: Readonly<{ onEnter: () => void }>) {
  const game = useGame();
  return (
    <div className="landing min-h-dvh bg-[var(--l-bg)] text-[var(--l-text)]">
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 pt-6 sm:px-10">
        <Logo />
        <ThemeToggle />
      </header>
      <main>
        <section aria-label="Dead Code Detective" className="mx-auto grid max-w-6xl items-center gap-12 px-6 pt-12 pb-16 sm:px-10 lg:grid-cols-[minmax(0,1fr)_26rem] lg:pt-16">
          <div>
            <h1 className="text-[clamp(3.25rem,8vw,6.25rem)] leading-[0.9] font-black tracking-[-0.05em]">
              Dead Code <span className="block">Detective</span>
            </h1>
            <p className="mt-6 max-w-lg text-xl leading-relaxed text-[var(--l-soft)]">An overnight crew finds code that nothing uses, proves it, and removes it in small tested patches.</p>
            <Actions onEnter={onEnter} />
            <CodeLines />
          </div>
          <div className="mx-auto w-full max-w-[26rem]">
            <div className="mx-auto -mb-8 w-full max-w-[24rem]">
              <Owl mood={moodOf(game.outcome, game.owlTurn)} focus={game.focus} />
            </div>
            <GamePanel game={game} />
          </div>
        </section>
        <section aria-label="What the crew promises" className="border-y border-[var(--l-line)] bg-[var(--l-band)]">
          <div className="mx-auto grid max-w-6xl gap-10 px-6 py-12 sm:grid-cols-3 sm:px-10">
            {PROMISES.map(({ title, text }) => (
              <div key={title}>
                <h2 className="text-xl leading-snug font-bold">{title}</h2>
                <p className="mt-3 text-sm leading-relaxed text-[var(--l-muted)]">{text}</p>
              </div>
            ))}
          </div>
        </section>
        <section aria-labelledby="agents" className="mx-auto max-w-6xl px-6 py-16 sm:px-10">
          <h2 id="agents" className="text-3xl font-extrabold tracking-[-0.02em]">
            Six agents, one job each
          </h2>
          <ul className="mt-8 grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3">
            {AGENTS.map(({ name, job, icon }) => (
              <li key={name} className="flex gap-3 border-t border-[var(--l-line)] py-4">
                <Icon>{icon}</Icon>
                <div>
                  <h3 className="text-sm font-bold">{name}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--l-muted)]">{job}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </main>
      <footer className="border-t border-[var(--l-line)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-6 text-sm text-[var(--l-muted)] sm:px-10">
          <Logo />
          <span>Draft pull requests by morning. Nothing is merged without you.</span>

        </div>
      </footer>
    </div>
  );
}
