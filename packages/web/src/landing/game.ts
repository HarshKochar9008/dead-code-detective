/** Noughts and crosses: the person is X, the owl is O. */
export type Mark = "X" | "O";
export type Board = readonly (Mark | null)[];

export const EMPTY: Board = Array.from({ length: 9 }, () => null);

const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
] as const;

export interface Win {
  mark: Mark;
  line: readonly number[];
}

export function winnerOf(board: Board): Win | null {
  for (const line of LINES) {
    const [a, b, c] = line;
    const mark = board[a];
    if (mark && mark === board[b] && mark === board[c]) return { mark, line };
  }
  return null;
}

/** "playing" while moves are left and nobody has won. */
export function outcomeOf(board: Board): "X" | "O" | "draw" | "playing" {
  const win = winnerOf(board);
  if (win) return win.mark;
  return board.every((cell) => cell !== null) ? "draw" : "playing";
}

export function place(board: Board, index: number, mark: Mark): Board {
  return board.map((cell, at) => (at === index ? mark : cell));
}

const free = (board: Board): number[] => board.flatMap((cell, at) => (cell === null ? [at] : []));

function completing(board: Board, mark: Mark): number | undefined {
  return free(board).find((at) => winnerOf(place(board, at, mark))?.mark === mark);
}

/**
 * The owl wins when it can and blocks when it must. Otherwise it prefers the centre, then picks at random, so that a fork
 * beats it: the game is meant to be won.
 */
export function owlMove(board: Board, random: () => number = Math.random): number {
  const open = free(board);
  if (open.length === 0) throw new Error("The board is full");
  const win = completing(board, "O") ?? completing(board, "X");
  if (win !== undefined) return win;
  if (board[4] === null) return 4;
  return open[Math.floor(random() * open.length)] ?? open[0] ?? 0;
}

/** Where a cell is, from -1 to 1 across and down, for the owl to look at. */
export function cellDirection(index: number): { x: number; y: number } {
  return { x: (index % 3) - 1, y: Math.floor(index / 3) - 1 };
}
