import { join } from "node:path";
import { openStore } from "../../src/index.ts";

const [dir = "", rounds] = process.argv.slice(2);

/** Opens one new store per round, each at a moment that every child shares. */
function openAll(start: number): string[] {
  const errors: string[] = [];
  for (let round = 0; round < Number(rounds); round++) {
    while (Date.now() < start + round * 40);
    try {
      openStore(join(dir, String(round))).close();
    } catch (error) {
      errors.push(String(error));
    }
  }
  return errors;
}

process.once("message", (start) => {
  process.send?.(openAll(Number(start)));
  process.disconnect();
});
process.send?.("ready");
