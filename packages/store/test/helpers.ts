import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const time = "2026-12-17T18:30:00.000Z";

export function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "dcd-store-"));
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
