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
  it("is 12 lowercase hex characters", () => {
    expect(unitKey("src/a.ts", "high")).toMatch(/^[0-9a-f]{12}$/);
  });

  it("is the same for the same input", () => {
    expect(unitKey("src/a.ts", "high")).toBe(unitKey("src/a.ts", "high"));
  });

  it("keeps the boundary between parts", () => {
    expect(unitKey("ab", "c")).not.toBe(unitKey("a", "bc"));
  });
});
