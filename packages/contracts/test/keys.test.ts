import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { findingKey, unitKey } from "../src/index.ts";

describe("findingKey", () => {
  it("is 12 lowercase hex characters", () => {
    expect(findingKey("unused-export", "src/a.ts", "foo")).toMatch(/^[0-9a-f]{12}$/);
  });

  it("is the same for the same input", () => {
    expect(findingKey("unused-export", "src/a.ts", "foo")).toBe(findingKey("unused-export", "src/a.ts", "foo"));
  });

  it("keeps the boundary between parts", () => {
    expect(findingKey("x", "ab", "c")).not.toBe(findingKey("x", "a", "bc"));
  });
});

describe("unitKey", () => {
  const scope = { repo: "owner/name", commit: "c1" };
  const key = unitKey(scope, "src/a.ts", "high");

  it("is the first 12 hex characters of SHA-256 over the parts joined with a null character", () => {
    const hash = createHash("sha256").update("owner/name\0c1\0src/a.ts\0high").digest("hex");
    expect(key).toBe(hash.slice(0, 12));
  });

  it("is the same for the same input", () => {
    expect(unitKey({ ...scope }, "src/a.ts", "high")).toBe(key);
  });

  it("differs between repositories, commits, paths and confidence levels", () => {
    const others = [
      unitKey({ ...scope, repo: "owner/other" }, "src/a.ts", "high"),
      unitKey({ ...scope, commit: "c2" }, "src/a.ts", "high"),
      unitKey(scope, "src/b.ts", "high"),
      unitKey(scope, "src/a.ts", "low"),
    ];
    expect(new Set([key, ...others]).size).toBe(5);
  });

  it("keeps the boundary between parts", () => {
    expect(unitKey(scope, "ab", "c")).not.toBe(unitKey(scope, "a", "bc"));
  });
});
