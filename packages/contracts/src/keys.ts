import { createHash } from "node:crypto";

function shortHash(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 12);
}

/** Identifies one finding. The same type, path and symbol always give the same key. */
export function findingKey(type: string, path: string, symbol: string): string {
  return shortHash(type, path, symbol);
}

/**
 * Identifies one cleanup unit: all findings of one confidence level in one file, at one commit of one repository.
 * Approvals are stored under this key, so an approval never covers another repository or later code.
 */
export function unitKey(scope: { repo: string; commit: string }, path: string, confidence: string): string {
  return shortHash(scope.repo, scope.commit, path, confidence);
}
