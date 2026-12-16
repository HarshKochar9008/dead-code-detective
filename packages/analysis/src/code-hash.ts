import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Candidate } from "@dcd/contracts";
import { findDefinition } from "./exports.ts";
import { openProject } from "./project.ts";
import { declaredVersion, dirOf, parsePackageJson } from "./repository.ts";

async function declarationText(root: string, { path, symbol }: Candidate): Promise<string | undefined> {
  const { compiler } = await openProject(root);
  const nodes = findDefinition(compiler, path, symbol)?.nodes ?? [];
  // Without the comments before it, which can be about something else.
  return nodes.length === 0 ? undefined : nodes.map((node) => node.getText()).join("\n");
}

function declaredRange({ path, symbol }: Candidate, manifest: string): string | undefined {
  const json = parsePackageJson(manifest);
  const version = json && declaredVersion({ path, dir: dirOf(path), json }, symbol);
  return version === undefined ? undefined : `${symbol}@${version}`;
}

/**
 * Identifies the flagged code itself, so that a rejected finding stays away until that code changes. Whatever is no
 * longer there is identified by its whole file.
 */
export async function codeHash(root: string, candidate: Candidate): Promise<string> {
  const file = await readFile(join(root, candidate.path));
  let own: string | undefined;
  if (candidate.type === "unused-export") own = await declarationText(root, candidate);
  if (candidate.type === "unused-dependency") own = declaredRange(candidate, file.toString("utf8"));
  return createHash("sha256")
    .update(own ?? file)
    .digest("hex");
}
