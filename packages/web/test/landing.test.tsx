// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Scene } from "three";
import { describe, expect, it, vi } from "vitest";
import { ENTERED_KEY, Entry } from "../src/Entry.tsx";
import { addLights } from "../src/landing/OwlScene.tsx";
import { type Board, EMPTY, cellDirection, outcomeOf, owlMove, place, winnerOf } from "../src/landing/game.ts";
import { buildOwl, eyeOpening, poseOwl } from "../src/landing/owl.ts";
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
  it("is built of parts that its pose moves", () => {
    const owl = buildOwl();
    expect(owl.body.children).toContain(owl.head);
    poseOwl(owl, { seconds: 1, look: { x: 1, y: -1 }, mood: "won", still: false });
    expect(owl.head.rotation.y).toBeGreaterThan(0);
    expect(owl.head.rotation.x).toBeLessThan(0);
    for (let frame = 0; frame < 60; frame += 1) poseOwl(owl, { seconds: 1, look: { x: 0, y: 0 }, mood: "lost", still: true });
    expect(owl.head.rotation.x).toBeCloseTo(0.35, 1);
    expect(owl.body.position.y).toBe(0);
    expect(owl.eyes.map((eye) => eye.scale.y)).toEqual([0.45, 0.45]);
    poseOwl(owl, { seconds: 2, look: { x: 0, y: 0 }, mood: "thinking", still: false });
    expect(owl.eyes[0]?.scale.y).toBe(1);
  });

  it("blinks now and then", () => {
    expect(eyeOpening(1)).toBe(1);
    expect(eyeOpening(3.7 + 0.07)).toBeLessThan(0.2);
  });

  it("is lit from the front", () => {
    const scene = new Scene();
    addLights(scene);
    expect(scene.children).toHaveLength(2);
  });
});

describe("the front door", () => {
  it("lets a draw in, and remembers it for the tab", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    sessionStorage.clear();
    fakeApi({ "GET /api/status": status() });
    render(<Entry />);
    const user = userEvent.setup();
    expect(screen.getByRole("heading", { level: 1, name: "Dead code detective" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enter the Command Centre" }).hasAttribute("disabled")).toBe(true);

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
    expect(await screen.findByText("A draw. The owl lets you in.")).toBeTruthy();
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
    expect(screen.getByRole("button", { name: "Enter the Command Centre" }).hasAttribute("disabled")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Play again" }));
    expect(screen.getAllByRole("button", { name: /: empty$/ })).toHaveLength(9);
    vi.restoreAllMocks();
  });

  it("can be skipped, and is not shown again in the same tab", async () => {
    sessionStorage.clear();
    fakeApi({ "GET /api/status": status() });
    const { unmount } = render(<Entry />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Skip to the dashboard" }));
    expect(await screen.findByRole("link", { name: "Command Centre" })).toBeTruthy();
    unmount();
    render(<Entry />);
    expect(screen.queryByText("Skip to the dashboard")).toBeNull();
  });

  it("says so where the browser has no WebGL", async () => {
    sessionStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<Entry />);
    expect(await screen.findByText(/The owl needs WebGL/, {}, { timeout: 5_000 })).toBeTruthy();
    vi.restoreAllMocks();
  });
});
