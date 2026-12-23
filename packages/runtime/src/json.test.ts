import { describe, expect, it } from "vitest";
import { canonicalJson } from "./json";

describe("canonicalJson", () => {
  it("sorts nested object keys while preserving array order", () => {
    expect(canonicalJson({ z: [{ b: 2, a: 1 }, null], a: true })).toBe(
      '{"a":true,"z":[{"a":1,"b":2},null]}',
    );
  });

  it("produces the same value for equivalent objects", () => {
    expect(canonicalJson({ b: 2, a: 1 })).toBe(
      canonicalJson({ a: 1, b: 2 }),
    );
  });
});
