import { stripVTControlCharacters } from "node:util";

/** Jest: `Tests:  1 failed, 2 passed, 3 total`. Vitest: `Tests  2 passed | 1 skipped (3)`. */
const TOTALS_START = /\bTests:? /;
const TOTALS = /^\d.*(?:\d total|\(\d+\))$/;
/** Mocha: `3 passing (12ms)` and `1 failing`. */
const MOCHA = /(?:^|\s)(\d+) (?:passing \(\d+[a-z]+\)|failing)$/;
/** Node's own runner: `ℹ pass 3`, or `# pass 3` as TAP. */
const NODE = /(?:^|\s)[ℹ#] (?:pass|fail) (\d+)$/;

function countIn(line: string): number | undefined {
  const totals = line.split(TOTALS_START)[1]?.trimStart() ?? "";
  if (TOTALS.test(totals)) {
    const ran = totals.split(/[,|]/).map((part) => /^(\d+) (?:passed|failed)/.exec(part.trim())?.[1] ?? 0);
    return ran.reduce<number>((sum, count) => sum + Number(count), 0);
  }
  const count = (MOCHA.exec(line) ?? NODE.exec(line))?.[1];
  return count === undefined ? undefined : Number(count);
}

/**
 * How many tests ran, from the summaries that vitest, jest, mocha or node:test printed, or undefined without one. The
 * summaries of several packages are added up. Skipped tests do not count, so a test that stops running is noticed.
 */
export function testCount(output: string): number | undefined {
  const lines = stripVTControlCharacters(output).split("\n");
  const counts = lines.map((line) => countIn(line.trimEnd())).filter((count) => count !== undefined);
  return counts.length === 0 ? undefined : counts.reduce((sum, count) => sum + count, 0);
}
