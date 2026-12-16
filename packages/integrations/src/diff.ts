/** A test on its own, not a group, a hook or a test that is skipped. */
const RUNNING_TEST = /^(?:it|test)(?:\.(?:only|each|concurrent|sequential|fails|failing))*\(/;

function changedTests(diff: string, sign: "-" | "+"): string[] {
  return diff
    .split("\n")
    .filter((line) => line.startsWith(sign) && /^.\s*(?:it|test|describe)\b[.\w]*\(/.test(line))
    .map((line) => line.slice(1).trim());
}

/** The first lines of the tests a git diff removes. */
export function removedTests(diff: string): string[] {
  return changedTests(diff, "-");
}

/** How many fewer tests should run after a git diff. One that it moves or renames is still there. */
export function removedTestCount(diff: string): number {
  const count = (sign: "-" | "+") => changedTests(diff, sign).filter((line) => RUNNING_TEST.test(line)).length;
  return Math.max(0, count("-") - count("+"));
}
