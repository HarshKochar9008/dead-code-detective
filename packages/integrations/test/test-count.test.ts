import { expect, it } from "vitest";
import { testCount } from "../src/index.ts";

it.each<[string, string, number | undefined]>([
  ["vitest", " Test Files  1 failed | 4 passed (5)\n      Tests  2 failed | 30 passed | 1 skipped (33)\n   Start at  1", 32],
  ["vitest in colour", "\u001B[2m      Tests \u001B[22m \u001B[1m\u001B[32m7 passed\u001B[39m\u001B[22m\u001B[90m (7)\u001B[39m", 7],
  ["jest", "Test Suites: 1 failed, 2 passed, 3 total\nTests:       1 failed, 2 skipped, 5 passed, 8 total\n", 6],
  ["jest, all skipped", "Tests:       2 skipped, 2 total", 0],
  ["mocha", "\n  12 passing (34ms)\n  1 pending\n  2 failing\n\n  1) a test\n", 14],
  ["node:test", "ℹ tests 5\nℹ suites 1\nℹ pass 3\nℹ fail 1\nℹ cancelled 0\nℹ skipped 1", 4],
  ["node:test as TAP", "1..3\n# tests 3\n# suites 0\n# pass 3\n# fail 0\n", 3],
  ["several packages", "> a\n# pass 3\n# fail 0\n> b\nTests:       2 passed, 2 total\n> c\n  1 passing (2s)\n", 6],
  ["packages with a prefix", "web test:       Tests  3 passed (3)\r\napi:test: Tests:       2 passed, 2 total", 5],
  ["another runner", "all 5 tests passed\nok", undefined],
  ["text that only looks like one", "Tests are 5 passed\npassing 5\n# pass the salt 3\n5 passing cars", undefined],
  ["nothing", "", undefined],
])("counts the tests that ran with %s", (_runner, out, count) => {
  expect(testCount(out)).toBe(count);
});
