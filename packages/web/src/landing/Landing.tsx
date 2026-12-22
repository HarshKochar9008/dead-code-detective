import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { type Board, EMPTY, type Mark, cellDirection, outcomeOf, owlMove, place, winnerOf } from "./game.ts";
import type { Mood } from "./owl.ts";
import { GunLogo } from "../shot.tsx";
import { ThemeToggle } from "../theme.tsx";

const OwlScene = lazy(() => import("./OwlScene.tsx"));

/** Long enough to see the owl think, short enough not to wait for it. */
const OWL_THINKS_MS = 550;

const OUTCOME_WORDS = {
  X: "You beat the night owl.",
  draw: "A draw. The owl lets you in.",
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

function Cell({ index, mark, isWinning, disabled, onPlay }: Readonly<{ index: number; mark: Mark | null; isWinning: boolean; disabled: boolean; onPlay: (index: number) => void }>) {
  const look = isWinning ? "border-accent bg-accent text-on-ink" : "border-line-strong bg-sheet enabled:hover:border-accent enabled:hover:bg-tint";
  return (
    <button
      type="button"
      aria-label={cellLabel(index, mark, isWinning)}
      disabled={disabled || mark !== null}
      onClick={() => onPlay(index)}
      className={`display grid size-16 place-items-center rounded-md border text-3xl transition ${look}`}
    >
      {mark}
    </button>
  );
}

function BoardPanel({ game }: Readonly<{ game: Game }>) {
  const { board, owlTurn, outcome, play, reset } = game;
  const winning = winnerOf(board)?.line ?? [];
  const turn = owlTurn ? "The owl is thinking…" : "Your move. You are X.";
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-5 border-t border-line px-6 py-6">
      <div role="group" aria-label="Noughts and crosses" className="grid grid-cols-3 gap-1.5">
        {board.map((mark, index) => (
          <Cell key={index} index={index} mark={mark} isWinning={winning.includes(index)} disabled={owlTurn || outcome !== "playing"} onPlay={play} />
        ))}
      </div>
      <div className="w-52">
        <p className="label text-muted">Beat the night owl</p>
        <p aria-live="polite" className="mt-2 text-lg font-semibold leading-snug">
          {outcome === "playing" ? turn : OUTCOME_WORDS[outcome]}
        </p>
        {outcome !== "playing" && (
          <button type="button" onClick={reset} className="label mt-4 underline underline-offset-4">
            Play again
          </button>
        )}
      </div>
    </div>
  );
}

function EnterButton({ outcome, onEnter }: Readonly<{ outcome: Game["outcome"]; onEnter: () => void }>) {
  const isOpen = outcome === "X" || outcome === "draw";
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isOpen) button.current?.focus();
  }, [isOpen]);
  return (
    <div>
      <button
        ref={button}
        type="button"
        onClick={onEnter}
        disabled={!isOpen}
        aria-describedby="enter-hint"
        className="inline-flex h-12 items-center rounded-md bg-accent px-6 text-base font-semibold text-on-ink transition enabled:hover:bg-accent-strong active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50"
      >
        Enter the Command Centre
      </button>
      <p id="enter-hint" className="label mt-3 text-muted">
        {isOpen ? "Unlocked" : "Win or draw against the owl to unlock"}
      </p>
    </div>
  );
}

/** The front door, on one screen: the name, one sentence, the owl and the game. */
export function Landing({ onEnter }: Readonly<{ onEnter: () => void }>) {
  const game = useGame();
  return (
    <div className="grid min-h-dvh gap-8 p-6 sm:p-8 lg:h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] lg:gap-12 lg:p-10">
      <main className="flex min-h-0 flex-col">
        <header className="flex items-center justify-between gap-4">
          <GunLogo />
          <ThemeToggle />
        </header>
        <div className="my-auto max-w-xl py-12 lg:pl-1">
          <p className="label text-muted">Overnight · Local · Never merges</p>
          <h1 className="display mt-5 text-[clamp(3.25rem,7vw,6.5rem)] leading-[0.95]">
            Dead code <span className="block">detective</span>
          </h1>
          <p className="mt-8 max-w-md text-lg leading-relaxed">An overnight crew finds code that nothing uses, proves it, and removes it in small tested patches.</p>
          <p className="label mt-4 text-muted">Draft pull requests by morning. Nothing is merged without you.</p>
          <div className="mt-10">
            <EnterButton outcome={game.outcome} onEnter={onEnter} />
          </div>
        </div>
        <nav aria-label="Front door" className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4">
          <button type="button" onClick={onEnter} className="label underline underline-offset-4 hover:text-ink">
            Skip to the dashboard
          </button>
        </nav>
      </main>
      <section aria-label="The night owl and its game" className="card flex min-h-[36rem] flex-col overflow-hidden lg:min-h-0">
        <div className="relative min-h-64 flex-1 dark:bg-[radial-gradient(circle_at_50%_45%,#3a3a48,transparent_70%)]">
          <Suspense fallback={<p className="label p-6 text-muted">The owl is waking up…</p>}>
            <OwlScene look={game.focus === null ? null : cellDirection(game.focus)} mood={moodOf(game.outcome, game.owlTurn)} />
          </Suspense>
        </div>
        <BoardPanel game={game} />
      </section>
    </div>
  );
}
