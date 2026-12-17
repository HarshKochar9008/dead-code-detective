import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as browser from "../src/browser.ts";
import * as all from "../src/index.ts";

const src = join(import.meta.dirname, "../src");

/** Every file that a file leads to, and every package that those name. */
function importsOf(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const names = [...readFileSync(join(src, file), "utf8").matchAll(/from "([^"]+)"/g)].map(([, name = ""]) => name);
  for (const name of names) {
    if (name.startsWith("./")) importsOf(name.slice(2), seen);
    else seen.add(name);
  }
  return seen;
}

it("the entry for browsers needs nothing that only Node.js has", () => {
  const imports = importsOf("browser.ts");
  expect(imports).toContain("schemas.ts");
  expect([...imports].filter((name) => !name.endsWith(".ts"))).toEqual(["zod"]);
});

it("the entry for browsers has everything but the keys, which need a hash of Node.js", () => {
  const missing = Object.keys(all).filter((name) => !(name in browser));
  expect(missing.toSorted(all.compareText)).toEqual(["findingKey", "unitKey"]);
});
