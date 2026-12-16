/**
 * The lines a git diff adds and removes, with the files they are in. Leaves out where they are and what surrounds
 * them, so the same change made on a later commit gives the same text.
 */
export function changedLines(diff: string): string {
  return diff
    .split("\n")
    .filter((line) => line !== "" && !/^(?: |@@|index )/.test(line))
    .join("\n");
}

/** The first lines of the tests a git diff removes. */
export function removedTests(diff: string): string[] {
  return diff
    .split("\n")
    .filter((line) => /^-\s*(?:it|test|describe)\b[.\w]*\(/.test(line))
    .map((line) => line.slice(1).trim());
}
