import { expect, it } from "vitest";
import { compareText } from "../src/index.ts";

it("orders text by code units, not by the rules of a language", () => {
  const sorted = ["B", "_", "a", "a/b", "b", "é"];
  expect(["é", "b", "a/b", "_", "a", "B"].sort(compareText)).toEqual(sorted);
  expect(compareText("a", "a")).toBe(0);
});
