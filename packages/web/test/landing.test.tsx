// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ENTERED_KEY, Entry } from "../src/Entry.tsx";
import { Owl, PUPIL_REACH, TURN_DEGREES, headPose, lookTowards, pupilPose } from "../src/landing/Owl.tsx";
import { type Board, EMPTY, cellDirection, outcomeOf, owlMove, place, winnerOf } from "../src/landing/game.ts";
import { fakeApi, status } from "./helpers.tsx";

const board = (text: string): Board => [...text].map((char) => (char === "X" || char === "O" ? char : null));

describe("the game", () => {
  it("finds three in a row, a draw and a game still going", () => {
    expect(winnerOf(board("XXX......"))).toEqual({ mark: "X", line: [0, 1, 2] });
    expect(winnerOf(board("O...O...O"))).toEqual({ mark: "O", line: [0, 4, 8] });
    expect(outcomeOf(board("XOXXOOOXX"))).toBe("draw");
    expect(outcomeOf(EMPTY)).toBe("playing");
    expect(place(EMPTY, 4, "X")).toEqual(board("....X...."));
  });

  it("has the owl win when it can, block when it must, and take the centre", () => {
    expect(owlMove(board("OO.XX...."))).toBe(2);
    expect(owlMove(board("XX..O...."))).toBe(2);
    expect(owlMove(board("X........"))).toBe(4);
    expect(owlMove(board("X...O...X"), () => 0)).toBe(1);
    expect(() => owlMove(board("XOXXOOOXX"))).toThrow("full");
  });

  it("can be beaten with a fork", () => {
    // X takes the centre, the owl picks an edge at random, and X builds two threats at once.
    let game = place(EMPTY, 4, "X");
    game = place(game, owlMove(game, () => 0.15), "O");
    expect(game[1]).toBe("O");
    game = place(game, 0, "X");
    game = place(game, owlMove(game), "O");
    expect(game[8]).toBe("O");
    game = place(game, 6, "X");
    game = place(game, owlMove(game), "O");
    expect(game[2]).toBe("O");
    expect(outcomeOf(place(game, 3, "X"))).toBe("X");
  });

  it("gives each cell's direction for the owl to look", () => {
    expect(cellDirection(0)).toEqual({ x: -1, y: -1 });
    expect(cellDirection(5)).toEqual({ x: 1, y: 0 });
  });
});

describe("the owl", () => {
  it("looks further to the side the further the pointer is, and never past it", () => {
    expect(lookTowards(0, 0)).toEqual({ x: 0, y: 0 });
    expect(lookTowards(260, -260)).toEqual({ x: 0.5, y: -0.5 });
    expect(lookTowards(1e9, 0).x).toBeLessThan(1);
    expect(pupilPose({ x: 1, y: -0.5 })).toEqual({ x: PUPIL_REACH, y: -PUPIL_REACH / 2 });
  });

  it("turns its head towards what it looks at, grows when it wins and slumps when it loses", () => {
    expect(headPose("idle", { x: 0.5, y: 0 })).toBe(`translateX(2.0px) rotate(${(TURN_DEGREES / 2).toFixed(1)}deg)`);
    expect(headPose("won", { x: 0, y: 0 })).toContain("scale(1.08)");
    expect(headPose("lost", { x: 1, y: 1 })).toContain("rotate(-10deg)");
  });

  it("follows the pointer, and says how it is", async () => {
    render(<Owl mood="idle" focus={null} />);
    const owl = screen.getByRole("img", { name: "The night owl" });
    const before = owl.style.transform;
    fireEvent.pointerMove(globalThis as unknown as Window, { clientX: 2000, clientY: 0 });
    await waitFor(() => expect(owl.style.transform).not.toBe(before));
    render(<Owl mood="lost" focus={4} />);
    expect(screen.getByRole("img", { name: "The night owl, beaten" })).toBeTruthy();
  });
});

describe("the front door", () => {
  it("plays a game to a draw, then lets you in and remembers it for the tab", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    sessionStorage.clear();
    fakeApi({ "GET /api/status": status() });
    render(<Entry />);
    const user = userEvent.setup();
    expect(screen.getByRole("heading", { level: 1, name: "Dead Code Detective" })).toBeTruthy();
    expect(screen.getByText("Or play a round against the night owl first.")).toBeTruthy();
    expect(screen.getByText("Pick any square to start.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Switch to the (light|dark) theme$/ })).toBeTruthy();

    // The owl's replies with random() at 0 are 4, 1, 6 and 5, which ends in a draw.
    for (const label of [
      "Row 1, column 1: empty",
      "Row 3, column 3: empty",
      "Row 3, column 2: empty",
      "Row 1, column 3: empty",
      "Row 2, column 1: empty",
    ]) {
      const cell = await screen.findByRole("button", { name: label });
      await waitFor(() => expect(cell.hasAttribute("disabled")).toBe(false));
      await user.click(cell);
      expect(screen.getByRole("button", { name: label.replace("empty", "X") })).toBeTruthy();
    }
    expect(await screen.findByText("A draw.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Enter the Command Centre" }));
    expect(sessionStorage.getItem(ENTERED_KEY)).toBe("yes");
    expect(await screen.findByRole("link", { name: "Command Centre" })).toBeTruthy();
    vi.restoreAllMocks();
  });

  it("starts again after the owl wins", async () => {
    sessionStorage.clear();
    vi.spyOn(Math, "random").mockReturnValue(0);
    render(<Entry />);
    const user = userEvent.setup();
    // X plays 1, 2 and 5 while the owl takes the centre, 0 and then 8.
    for (const label of ["Row 1, column 2: empty", "Row 1, column 3: empty", "Row 2, column 3: empty"]) {
      const cell = await screen.findByRole("button", { name: label });
      await waitFor(() => expect(cell.hasAttribute("disabled")).toBe(false));
      await user.click(cell);
    }
    expect(await screen.findByText("The owl wins this one. Play again.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Play again" }));
    expect(screen.getAllByRole("button", { name: /: empty$/ })).toHaveLength(9);
    vi.restoreAllMocks();
  });

  it("lets you in without playing, and is not shown again in the same tab", async () => {
    sessionStorage.clear();
    fakeApi({ "GET /api/status": status() });
    const { unmount } = render(<Entry />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Enter the Command Centre" }));
    expect(await screen.findByRole("link", { name: "Command Centre" })).toBeTruthy();
    unmount();
    render(<Entry />);
    expect(screen.queryByText("Enter the Command Centre")).toBeNull();
  });

  it("says what the crew promises, and names its six agents and their jobs", () => {
    sessionStorage.clear();
    render(<Entry />);
    for (const promise of ["Draft pull requests by morning", "Nothing merged without you", "Runs locally"]) {
      expect(screen.getByRole("heading", { name: promise })).toBeTruthy();
    }
    const agents = screen.getByRole("region", { name: "Six agents, one job each" });
    for (const agent of ["Scout", "Archaeologist", "Investigator", "Cleaner", "Test Engineer", "Auditor"]) {
      expect(within(agents).getByRole("heading", { name: agent })).toBeTruthy();
    }
  });
});
