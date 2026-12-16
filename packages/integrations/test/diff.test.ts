import { describe, expect, it } from "vitest";
import { removedTestCount, removedTests } from "../src/index.ts";

describe("removedTests", () => {
  it("finds tests that are removed, not those that are added or kept", () => {
    expect(removedTests("-  it('a', f)\n+  it('b', f)\n   it('c', f)\n-describe.skip('d', f)\n-  item('e')")).toEqual([
      "it('a', f)",
      "describe.skip('d', f)",
    ]);
  });
});

describe("removedTestCount", () => {
  it.each([
    ["each removed test", "-it('a', f)\n-  test.only('b', f)\n-test.concurrent.each([1])('c', f)", 3],
    ["no groups or hooks", "-describe('a', () => {\n-  it('b', f)\n-test.beforeEach(f)\n-test.describe('c', f)", 1],
    ["no tests that did not run", "-it.skip('a', f)\n-test.todo('b')", 0],
    ["a renamed or moved test as still there", "-it('a', f)\n+it('b', f)\n-it('c', f)", 1],
    ["nothing when tests are added", "+it('a', f)", 0],
  ])("counts %s", (_what, diff, count) => {
    expect(removedTestCount(diff)).toBe(count);
  });
});
